'use client';
import { KEY_DAYS, KEY_PERMISSIONS, type KeyPermission } from '@churngrid/contract';
import {
  Badge,
  Button,
  Card,
  Checkbox,
  Code,
  Dialog,
  Dropdown,
  Empty,
  Field,
  Message,
  Table,
  TextField,
  type Tone,
  useToast,
} from '@churngrid/ui';
import { Key, Plus } from '@churngrid/ui/icons';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useAgain } from './again.tsx';
import { ask, type Refused, useForm, valuesOf } from './ask.ts';
import { Moment } from './frame.tsx';
import { useHere } from './inside.tsx';
import { ago, day, moment } from './time.ts';

interface ApiKey {
  id: string;
  name: string;
  start: string;
  can: KeyPermission[];
  addresses: string[];
  status: 'active' | 'replaced' | 'expired' | 'revoked';
  person: string;
  createdAt: string;
  expiresAt: string;
  usedAt: string | null;
}
interface NewKey {
  name: string;
  key: string;
}
interface Question {
  title: string;
  about: string;
  yes: string;
  danger?: boolean;
  work: () => Promise<void>;
}
/** Long enough to put a new one in place without a rush. */
const SOON = 14 * 24 * 60 * 60_000;
const badge = ({ status, expiresAt }: ApiKey): [Tone | undefined, string] => {
  if (status === 'active') return Date.parse(expiresAt) - Date.now() < SOON ? ['warn', 'Ends soon'] : ['ok', 'Active'];
  if (status === 'replaced') return ['warn', 'Being replaced'];
  return [undefined, status === 'expired' ? 'Expired' : 'Revoked'];
};

export function ApiKeys() {
  const { me, organisation, workspace } = useHere();
  const say = useToast();
  const at = `/organisations/${organisation.id}/workspaces/${workspace.id}/keys`;
  const [keys, setKeys] = useState<ApiKey[]>();
  const [problem, setProblem] = useState('');
  const [making, setMaking] = useState(false);
  const [made, setMade] = useState<NewKey>();
  const [question, setQuestion] = useState<Question>();
  const [failed, setFailed] = useState('');
  const [busy, setBusy] = useState(false);
  const { guard, dialog } = useAgain(me);
  const read = useCallback(
    () =>
      ask<{ keys: ApiKey[] }>(at).then(
        (all) => {
          setKeys(all.keys);
          setProblem('');
        },
        (e: Refused) => setProblem(e.message),
      ),
    [at],
  );
  useEffect(() => {
    read();
  }, [read]);

  const consider = (next?: Question) => {
    setQuestion(next);
    setFailed('');
  };
  const replace = ({ id, name }: ApiKey) =>
    consider({
      title: `Replace “${name}”?`,
      about:
        'The new key can do the same, and lasts as long as this one did when it was new. The old key works for 24 more hours, or until it ends if that is sooner. Put the new one in your system before then. If somebody else may have the old key, revoke it as well.',
      yes: 'Create the new key',
      work: async () => setMade(await guard(() => ask<NewKey>(`${at}/replace`, { id }, me.token))),
    });
  const revoke = ({ id, name, status }: ApiKey) =>
    consider({
      ...(status === 'replaced'
        ? {
            title: `Revoke the old “${name}”?`,
            about: 'It stops at once. This does not change the key that replaced it.',
          }
        : {
            title: `Revoke “${name}”?`,
            about:
              'It stops at once, and any system that uses it is refused. This cannot be undone. The key stays in this list for 30 days, and in the audit trail.',
          }),
      yes: 'Revoke',
      danger: true,
      work: async () => {
        await ask(`${at}/revoke`, { id }, me.token);
        say(`${name} revoked`);
      },
    });
  const answer = async () => {
    setBusy(true);
    setFailed('');
    try {
      await question?.work();
      await read();
      consider();
    } catch (e) {
      // Somebody who stops a key has to know that it has not stopped
      setFailed((e as Refused).message);
    }
    setBusy(false);
  };

  const create = (
    <Button kind="primary" icon={Plus} onClick={() => setMaking(true)}>
      Create a key
    </Button>
  );
  return (
    <>
      {problem && <Message tone="bad">{problem}</Message>}
      {!keys && !problem && <Moment />}
      {keys && (
        <Card
          title="API keys"
          about="One for each system. A key works in this workspace only, and is shown once. For now it can only be checked: scoring with a key is not built yet."
          actions={keys.length > 0 && create}
          flush
        >
          {keys.length === 0 ? (
            <Empty icon={Key} title="No keys yet" actions={create}>
              Create one for each system that will use this workspace, such as your CRM.
            </Empty>
          ) : (
            <Table<ApiKey>
              label="Keys"
              rows={keys}
              rowKey={(k) => k.id}
              columns={[
                {
                  title: 'Name',
                  cell: (k) => (
                    <>
                      <strong className="wrap">{k.name}</strong>
                      <div className="muted small mono">{k.start}…</div>
                    </>
                  ),
                },
                {
                  title: 'Status',
                  cell: (k) => {
                    const [tone, words] = badge(k);
                    return <Badge {...(tone ? { tone } : {})}>{words}</Badge>;
                  },
                },
                {
                  title: 'Can',
                  wide: true,
                  cell: (k) => (
                    <>
                      {k.can.map((c) => (
                        <div key={c}>{KEY_PERMISSIONS[c]}</div>
                      ))}
                      {k.addresses.length > 0 && (
                        <div className="muted small wrap">
                          Only from {k.addresses.slice(0, 3).join(', ')}
                          {k.addresses.length > 3 && ` and ${k.addresses.length - 3} more`}
                        </div>
                      )}
                    </>
                  ),
                },
                {
                  title: 'Created',
                  cell: (k) => (
                    <>
                      {day(k.createdAt)}
                      <div className="muted small">{k.person}</div>
                    </>
                  ),
                },
                { title: 'Last used', cell: (k) => (k.usedAt ? ago(k.usedAt) : 'Never') },
                {
                  title: 'Ends',
                  // Hours matter only when there are few of them
                  cell: (k) =>
                    k.status !== 'revoked' && (k.status === 'replaced' ? moment(k.expiresAt) : day(k.expiresAt)),
                },
                {
                  title: 'Change',
                  actions: true,
                  cell: (k) => (
                    <span className="row">
                      {k.status === 'active' && (
                        <Button small onClick={() => replace(k)}>
                          Replace<span className="sr"> {k.name}</span>
                        </Button>
                      )}
                      {(k.status === 'active' || k.status === 'replaced') && (
                        <Button small onClick={() => revoke(k)}>
                          Revoke
                          <span className="sr">
                            {' '}
                            {k.status === 'replaced' && 'the old '}
                            {k.name}
                          </span>
                        </Button>
                      )}
                    </span>
                  ),
                },
              ]}
            />
          )}
        </Card>
      )}
      <Create
        open={making}
        onClose={() => setMaking(false)}
        make={async (form) => {
          const key = await guard(() => ask<NewKey>(at, form, me.token));
          if (!key) return;
          setMaking(false);
          setMade(key);
          await read();
        }}
      />
      <Dialog
        open={Boolean(question)}
        // Its answer belongs to this question, so it stays until there is one
        onClose={busy ? undefined : () => consider()}
        title={question?.title ?? ''}
        about={question?.about}
        footer={
          <>
            <Button disabled={busy} onClick={() => consider()}>
              Cancel
            </Button>
            <Button kind={question?.danger ? 'danger' : 'primary'} busy={busy} onClick={answer}>
              {question?.yes}
            </Button>
          </>
        }
      >
        {failed && <Message tone="bad">{failed}</Message>}
      </Dialog>
      <Dialog
        open={Boolean(made)}
        title="Copy the new key"
        about={`For “${made?.name}”. This is the only time it is shown. Keep it like a password: in the system that will use it, or in a password manager. If it is lost, press Replace in the list to get a new one.`}
        footer={
          <Button kind="primary" onClick={() => setMade(undefined)}>
            I have copied it
          </Button>
        }
      >
        {made && (
          <>
            <Code language="bash" name="the key">
              {made.key}
            </Code>
            <h3>See that it works</h3>
            <p className="hint">
              Paste this into a terminal on a Mac or Linux, or into Git Bash on Windows. The answer says what the key
              can do and when it ends.
            </p>
            <Code language="bash" name="the command">
              {`export CHURNGRID_KEY="${made.key}"\ncurl ${location.origin}/v1/key -H "Authorization: Bearer $CHURNGRID_KEY"`}
            </Code>
          </>
        )}
      </Dialog>
      {dialog}
    </>
  );
}

function Create(props: { open: boolean; onClose: () => void; make: (form: object) => Promise<void> }) {
  const form = useRef<HTMLFormElement>(null);
  const { busy, faults, message, run, clear } = useForm(form);
  const close = () => {
    clear();
    props.onClose();
  };
  return (
    <Dialog
      open={props.open}
      onClose={close}
      title="Create an API key"
      about="Give each system a key of its own, with only what it needs."
      footer={
        <>
          <Button onClick={close}>Cancel</Button>
          <Button kind="primary" type="submit" form="new-key" busy={busy}>
            {busy ? 'Creating' : 'Create'}
          </Button>
        </>
      }
    >
      <form
        id="new-key"
        ref={form}
        className="stack"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          const { name = '', days, addresses = '' } = valuesOf(form.current);
          const can = new FormData(e.currentTarget).getAll('can');
          run(() =>
            props.make({ name, can, days: Number(days), addresses: addresses.split(/[\s,]+/).filter(Boolean) }),
          );
        }}
      >
        {message && <Message tone="bad">{message}</Message>}
        <Field
          label="Name"
          error={faults.name}
          hint="The system that will use it, so that you know later what stops if you revoke it."
        >
          <TextField name="name" placeholder="CRM nightly job" maxLength={80} data-first />
        </Field>
        <fieldset className="stack" aria-describedby={faults.can && 'can-fault'}>
          <legend className="lab">It can</legend>
          {faults.can && (
            <p className="err" id="can-fault">
              {faults.can}
            </p>
          )}
          {Object.entries(KEY_PERMISSIONS).map(([value, words]) => (
            <Checkbox key={value} name="can" value={value}>
              {words} <code className="muted">{value}</code>
            </Checkbox>
          ))}
        </fieldset>
        <Field
          label="It lasts"
          hint="After that it stops working. This page says “Ends soon” for the last 14 days, so that you can replace it in time."
        >
          <Dropdown
            name="days"
            options={KEY_DAYS.map((d) => ({ value: String(d), label: d === 365 ? 'A year' : `${d} days` }))}
            defaultValue="90"
          />
        </Field>
        <Field
          label="Only from these addresses"
          error={faults.addresses}
          hint="Optional. The internet (IP) addresses the system calls from, with a space between them, such as 203.0.113.7 or 203.0.113.0/24. Leave this empty to allow any."
        >
          <TextField name="addresses" maxLength={2500} autoCapitalize="none" spellCheck={false} />
        </Field>
      </form>
    </Dialog>
  );
}
