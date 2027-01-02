'use client';
import { can, KEEP_LIMITS, whoCan } from '@churngrid/contract';
import {
  Badge,
  Button,
  Card,
  Dialog,
  Dropdown,
  Empty,
  Field,
  Head,
  Message,
  Progress,
  Table,
  TextField,
  useToast,
} from '@churngrid/ui';
import { CircleAlert, Lock, Shield } from '@churngrid/ui/icons';
import Link from 'next/link';
import { Suspense, useRef, useState } from 'react';
import { useAt } from '../../../../lib/add-file.tsx';
import { useAgain } from '../../../../lib/again.tsx';
import { ask, type Refused, useForm, valuesOf } from '../../../../lib/ask.ts';
import { Moment } from '../../../../lib/frame.tsx';
import { useHere } from '../../../../lib/inside.tsx';
import { useLive } from '../../../../lib/live.ts';
import { many } from '../../../../lib/sources.ts';
import { day, moment } from '../../../../lib/time.ts';
import { AboutOne } from './about-one.tsx';
import { type Guard, type PrivacyPage, type RequestPage, StillToDo } from './request.tsx';

export function Screen() {
  const { organisation } = useHere();
  return (
    <>
      <Head title="Privacy">
        How long things are kept, everything that is held about somebody, and erasing them when they ask.
      </Head>
      {can(organisation.role, 'privacy') ? (
        <Suspense fallback={<Moment />}>
          <Page />
        </Suspense>
      ) : (
        <Card>
          <Empty icon={Lock} title="Ask an Owner or Admin">
            {whoCan('privacy')} Tell them who it is about and what was asked for.
          </Empty>
        </Card>
      )}
    </>
  );
}

function Page() {
  const { me } = useHere();
  const at = `${useAt()}/privacy`;
  const { page, problem, doing } = useLive<PrivacyPage>(at);
  const { guard, dialog } = useAgain(me);
  if (!page) return problem ? <Message tone="bad">{problem}</Message> : <Moment />;
  const read = () => doing('read');
  return (
    <>
      {problem && <Message tone="bad">{problem}</Message>}
      <Replace page={page} />
      <AboutOne {...{ page, guard }} onConfirmed={read} />
      <Erased {...{ page, guard, read }} />
      {page.out.length > 0 && <KeptOut {...{ page, guard, read }} />}
      <Kept {...{ page, guard, read }} />
      {dialog}
    </>
  );
}

/** A version that learned from somebody who was erased, and still scores (FR-154). */
function Replace({ page: { versions, questions } }: { page: PrivacyPage }) {
  const { workspace } = useHere();
  return versions
    .filter((v) => v.stage === 'live')
    .map((v) => {
      const late = Date.parse(v.by) < Date.now();
      return (
        <Message
          key={`${v.goal} ${v.number}`}
          tone={late ? 'bad' : 'warn'}
          title={`Version ${v.number}${questions.length > 1 ? ` of “${v.question}”` : ''} ${late ? 'should have been replaced' : 'has to be replaced'} by ${day(v.by)}.`}
          actions={
            <Link className="btn sm" href={`/w/${workspace.id}/train?question=${v.goal}`}>
              Train a new version
            </Link>
          }
        >
          It learned from a record that was erased. Train a new version and put it live instead.
        </Message>
      );
    });
}

type Doing = { page: PrivacyPage; guard: Guard; read: () => Promise<void> };
function Erased({ page, guard, read }: Doing) {
  const at = useAt();
  const say = useToast();
  const { me } = useHere();
  const again = async (id: string) => {
    try {
      await guard(() => ask(`${at}/privacy/again`, { id }, me.token));
    } catch (e) {
      say((e as Refused).message, 'bad');
    }
    await read();
  };
  const [newest] = page.erasures;
  const how = (r: RequestPage) => {
    if (r.state === 'failed')
      return (
        <>
          <Badge tone="bad" icon={CircleAlert}>
            Did not finish
          </Badge>
          <div className="small wrap">
            {r.problem}
            {r.record && ' A part of it can be gone already. Trying again carries on safely.'}
          </div>
          {/* Without the ID it was not this that failed, and somebody has to search again */}
          {r.record && (
            <Button small onClick={() => again(r.id)}>
              Try again<span className="sr"> with {r.name}</span>
            </Button>
          )}
        </>
      );
    if (r.counts)
      return (
        <>
          {r.ended && moment(r.ended)}
          <div className="muted small">
            {many(r.counts.rows, 'row')} and {many(r.counts.scores, 'score')}
          </div>
        </>
      );
    return (
      <>
        <Progress percent={r.progress?.percent ?? 0} label={`${r.name}, how far it is`} />
        <div className="muted small">{r.progress?.doing ?? 'Waits for its turn'}</div>
      </>
    );
  };
  return (
    <Card
      title="Requests to erase"
      about="Keep the reference with the letter or the email that asked for it."
      flush
      footer={page.erasures.length > 0 && <StillToDo />}
    >
      <p className="sr" role="status">
        {newest?.state === 'done' && `${newest.name} is done.`}
        {newest?.state === 'failed' && `${newest.name} did not finish.`}
      </p>
      {page.erasures.length === 0 ? (
        <Empty icon={Shield} title="Nothing has been erased">
          Each request is listed here. It shows the ID until it is done, and then only a reference.
        </Empty>
      ) : (
        <Table<RequestPage>
          label="Requests to erase, newest first"
          rows={page.erasures}
          rowKey={(r) => r.id}
          columns={[
            {
              title: 'Request',
              cell: (r) => (
                <>
                  <span className="mono">{r.name}</span>
                  {/* Only until it is done */}
                  {r.record && <div className="muted small wrap">{r.record}</div>}
                </>
              ),
            },
            {
              title: 'Asked for',
              cell: (r) => (
                <>
                  {moment(r.at)}
                  <div className="muted small">{r.person}</div>
                </>
              ),
            },
            { title: 'Erased', cell: how },
            {
              title: 'Versions that learned from it',
              cell: (r) => {
                if (!r.counts) return '';
                const its = page.versions.filter((v) =>
                  r.counts?.versions.some((c) => c.goal === v.goal && c.number === v.number),
                );
                if (its.length === 0) return 'None';
                return its.map((v) => (
                  <div key={`${v.goal} ${v.number}`}>
                    Version {v.number}
                    <span className="muted small">
                      {v.stage === 'live' && ` by ${day(v.by)}`}
                      {v.stage === 'retired' && ', replaced'}
                      {(v.stage === 'candidate' || v.stage === 'waiting') && `, can go live until ${day(v.by)}`}
                    </span>
                  </div>
                ));
              },
            },
          ]}
        />
      )}
    </Card>
  );
}

/** IDs that are only like an erased one. Which they are nobody can list, because only hashes are kept (FR-176). */
function KeptOut({ page: { out }, guard, read }: Doing) {
  const { me } = useHere();
  const at = useAt();
  const say = useToast();
  const [open, setOpen] = useState(false);
  const [table, setTable] = useState(out[0]?.table ?? '');
  const form = useRef<HTMLFormElement>(null);
  const { busy, faults, message, run, clear } = useForm(form);
  const close = () => {
    setOpen(false);
    clear();
  };
  const letIn = () =>
    run(async () => {
      const id = valuesOf(form.current).id ?? '';
      if (!(await guard(() => ask(`${at}/privacy/let-in`, { table, id }, me.token)))) return;
      say('Let in. The next copy has it, if your data writes it exactly like this');
      close();
      await read();
    });
  return (
    <Card
      title="Kept out"
      about="An ID that is nearly that of an erased record is most likely the same one, so its rows are left out of every copy. Nobody can list them here, because ChurnGrid does not keep the IDs."
      flush
      footer={<Button onClick={() => setOpen(true)}>Let one in</Button>}
    >
      <Table<PrivacyPage['out'][number]>
        label="Tables that keep IDs out"
        rows={out}
        rowKey={(t) => t.table}
        columns={[
          { title: 'Table', cell: (t) => t.name },
          { title: 'Rows left out of the last copy', cell: (t) => t.rows.toLocaleString('en-GB'), number: true },
        ]}
      />
      {open && (
        <Dialog
          open
          onClose={busy ? undefined : close}
          title="Let one in"
          about="For one that is not the erased one, although its ID is nearly the same."
          footer={
            <>
              <Button disabled={busy} onClick={close}>
                Cancel
              </Button>
              <Button kind="primary" type="submit" form="let-in" busy={busy}>
                Let it in
              </Button>
            </>
          }
        >
          <form
            id="let-in"
            ref={form}
            className="stack"
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              letIn();
            }}
          >
            {message && <Message tone="bad">{message}</Message>}
            {out.length > 1 && (
              <Field label="Table">
                <Dropdown
                  value={table}
                  onChange={setTable}
                  options={out.map((t) => ({ value: t.table, label: t.name }))}
                />
              </Field>
            )}
            <Field
              label="ID"
              error={faults.id}
              hint="Exactly as your data writes it. An ID that was erased can never be let in."
            >
              <TextField name="id" autoCapitalize="none" autoComplete="off" spellCheck={false} />
            </Field>
          </form>
        </Dialog>
      )}
    </Card>
  );
}

const TIMES = [
  {
    name: 'singleDays',
    label: 'Single scores, in days',
    what: 'what other systems sent and single scores',
    unit: 'day',
    hint: 'Also what another system sent about a record, from the last time it sent anything.',
  },
  {
    name: 'runMonths',
    label: 'Scoring runs, in months',
    what: 'scoring runs',
    unit: 'month',
    hint: 'After 30 days only the last run of each day stays. The newest run always stays.',
  },
  {
    name: 'copyMonths',
    label: 'Copies of your data, in months',
    what: 'copies of your data',
    unit: 'month',
    hint: 'The newest copy always stays, and so does one behind a live version until that is replaced.',
  },
  {
    name: 'trailMonths',
    label: 'Audit trail, in months',
    what: 'entries of the audit trail',
    unit: 'month',
    hint: 'Of this workspace. The trail of the organisation is always kept for 84 months.',
  },
] as const;

type Times = PrivacyPage['rules'];
const sameTimes = (a: Times, b: Times) => TIMES.every(({ name }) => a[name] === b[name]);

function Kept({ page: { rules }, guard, read }: Doing) {
  const { me, organisation } = useHere();
  const at = useAt();
  const say = useToast();
  const form = useRef<HTMLFormElement>(null);
  const { busy, faults, message, run, clear } = useForm(form);
  const [less, setLess] = useState<string[]>([]);
  const [unsaved, setUnsaved] = useState(false);
  // What somebody is typing stays on top of the times it began with, so that saving it says when there are newer ones
  const [from, setFrom] = useState(rules);
  if (!unsaved && from !== rules) setFrom(rules);
  const newer = !sameTimes(from, rules);
  const sent = () => {
    const values = valuesOf(form.current);
    // A form says '' for a box that is empty, which is not a number of days
    return Object.fromEntries(TIMES.map(({ name }) => [name, Number(values[name]?.trim() || 0)]));
  };
  const save = async () => {
    setLess([]);
    if (!(await guard(() => ask(`${at}/privacy/keep`, { seen: from, ...sent() }, me.token)))) return;
    setUnsaved(false);
    say('Saved. It applies from the coming night');
    await read();
  };
  // A shorter time deletes something this very night, so it is said first (FR-9). Over newer
  // times nothing is saved, and so nothing deleted, and there is nothing to ask
  const begin = () => {
    const now = sent();
    const shorter = TIMES.filter(({ name }) => (now[name] ?? 0) < from[name]);
    // What is not allowed is for the form to say
    const right = TIMES.every(({ name }) => {
      const [least, most] = KEEP_LIMITS[name];
      return Number.isInteger(now[name]) && (now[name] ?? 0) >= least && (now[name] ?? 0) <= most;
    });
    if (shorter.length > 0 && right && !newer)
      setLess(shorter.map(({ name, what, unit }) => `${what} older than ${many(now[name] ?? 0, unit)}`));
    else run(save);
  };
  return (
    <Card
      title="How long things are kept"
      about="Every night, what is older than this is deleted for good. Uploaded files always go after a day, and answers to HubSpot after four."
    >
      {/* Begins again with what was saved, and not at each look at the page */}
      <form
        key={TIMES.map(({ name }) => from[name]).join(' ')}
        ref={form}
        className="stack"
        noValidate
        onChange={() => {
          const now = valuesOf(form.current);
          setUnsaved(TIMES.some(({ name }) => now[name] !== String(from[name])));
        }}
        onSubmit={(e) => {
          e.preventDefault();
          begin();
        }}
      >
        {message && <Message tone="bad">{message}</Message>}
        {/* While it is being saved, the newer times may be their own */}
        {unsaved && !busy && newer && (
          <div role="status">
            <Message
              tone="warn"
              title="Somebody else has changed these times."
              actions={
                <Button
                  small
                  onClick={() => {
                    clear();
                    setUnsaved(false);
                  }}
                >
                  Show theirs
                </Button>
              }
            >
              What you typed is still here, but cannot be saved over theirs. Look at theirs, then make your change
              again.
            </Message>
          </div>
        )}
        <div className="fields">
          {TIMES.map(({ name, label, ...more }) => (
            <Field key={name} label={label} error={faults[name]} hint={'hint' in more ? more.hint : undefined}>
              <TextField name={name} inputMode="numeric" defaultValue={String(from[name])} />
            </Field>
          ))}
        </div>
        <div className="row">
          <Button type="submit" busy={busy} why={can(organisation.role, 'config') ? undefined : whoCan('config')}>
            Save
          </Button>
        </div>
      </form>
      {less.length > 0 && (
        <Dialog
          open
          title="Keep less than before?"
          onClose={() => setLess([])}
          footer={
            <>
              <Button onClick={() => setLess([])}>Cancel</Button>
              <Button kind="danger" onClick={() => run(save)}>
                Save and delete
              </Button>
            </>
          }
        >
          <p>
            In the coming night, {new Intl.ListFormat('en-GB').format(less)} are deleted for good. This cannot be
            undone.
          </p>
        </Dialog>
      )}
    </Card>
  );
}
