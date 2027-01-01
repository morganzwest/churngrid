'use client';
import { APPROVED, can, isApproved, isBooks, whoCan } from '@churngrid/contract';
import {
  Button,
  Card,
  Dialog,
  Dropdown,
  Empty,
  Field,
  Head,
  Menu,
  Message,
  Table,
  Tabs,
  TextField,
  useToast,
} from '@churngrid/ui';
import { Compass, Ellipsis, FileUp, Flow, Key, Pencil, Refresh, Trash } from '@churngrid/ui/icons';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { DatabaseForm, OpenHubSpot, useDatabase } from '../../../../../lib/add-database.tsx';
import { FileSteps, useAt, useFile } from '../../../../../lib/add-file.tsx';
import { LinkForm } from '../../../../../lib/add-link.tsx';
import { approvedIn } from '../../../../../lib/add-source.tsx';
import { ask, Refused, useForm, valuesOf } from '../../../../../lib/ask.ts';
import { ApprovalForm } from '../../../../../lib/books.tsx';
import { Changed, Noted } from '../../../../../lib/changed.tsx';
import { Moment } from '../../../../../lib/frame.tsx';
import { useHere } from '../../../../../lib/inside.tsx';
import {
  EVERY,
  KINDS,
  many,
  number,
  questionsOf,
  SIGHT,
  type SourcePage,
  type SourceTable,
  STATUS,
  share,
  TYPES,
} from '../../../../../lib/sources.ts';
import { ago, moment, momentHere } from '../../../../../lib/time.ts';
import { Status } from '../screen.tsx';
import { SentAlone } from './sent.tsx';

/** What somebody does when a source can no longer be read. */
const again = (kind: SourcePage['kind']) =>
  isApproved(kind) ? 'Connect again' : kind === 'link' ? 'Change the link' : 'Change the sign-in';

export function Screen() {
  const { me, organisation, workspace, goal, to } = useHere();
  const { source: id } = useParams<{ source: string }>();
  const at = useAt();
  const router = useRouter();
  const say = useToast();
  const [source, setSource] = useState<SourcePage>();
  const [problem, setProblem] = useState<Refused>();
  const [open, setOpen] = useState<'file' | 'sign-in' | 'rename' | 'remove'>();
  const [busy, setBusy] = useState(false);
  const [approved, setApproved] = useState('');
  useEffect(() => {
    const back = approvedIn(new URLSearchParams(location.search));
    if (!back) return;
    // It can be used once
    history.replaceState(null, '', location.pathname);
    setApproved(back.id);
    setOpen('sign-in');
  }, []);
  const read = useCallback(
    () =>
      ask<SourcePage>(`${at}/sources/one?id=${encodeURIComponent(id)}`).then(
        (s) => {
          setSource(s);
          setProblem(undefined);
        },
        (e: Refused) => setProblem(e),
      ),
    [at, id],
  );
  useEffect(() => {
    read();
  }, [read]);
  const syncing = source?.status === 'syncing';
  // It waits for minutes before the next try
  const waiting = syncing && Boolean(source?.problem);
  useEffect(() => {
    if (!syncing) return;
    const again = setInterval(read, waiting ? 5000 : 1500);
    return () => clearInterval(again);
  }, [syncing, waiting, read]);
  const list = `/w/${workspace.id}/sources`;
  const above = (
    <>
      {goal.setup && goal.setup !== 'purpose' && (
        <>
          <Link href={to('setup?step=connect')}>Back to setup</Link>
          {' / '}
        </>
      )}
      <Link href={list}>Sources</Link>
    </>
  );
  if (problem?.problem.status === 404)
    return (
      <>
        <Head title="Source not found" above={above} />
        <Card>
          <Empty
            icon={Compass}
            title="There is nothing at this address"
            actions={
              <Link className="btn primary" href={list}>
                See your sources
              </Link>
            }
          >
            The source may have been removed.
          </Empty>
        </Card>
      </>
    );
  if (!source) return problem ? <Message tone="bad">{problem.message}</Message> : <Moment />;
  const why = can(organisation.role, 'build') ? undefined : whoCan('build');
  const remove = async () => {
    setBusy(true);
    try {
      await ask(`${at}/sources/remove`, { id }, me.token);
      say(`${source.name} removed`);
      router.push(list);
    } catch (e) {
      if (!(e instanceof Refused)) throw e;
      say(e.message, 'bad');
      setBusy(false);
      setOpen(undefined);
    }
  };
  const sync = async () => {
    setBusy(true);
    try {
      await ask(`${at}/sources/sync`, { id }, me.token);
      await read();
    } catch (e) {
      if (!(e instanceof Refused)) throw e;
      say(e.message, 'bad');
    }
    setBusy(false);
  };
  const partly = async () => {
    setBusy(true);
    try {
      await ask(`${at}/sources/partly`, { id, table: source.hidden }, me.token);
      await read();
    } catch (e) {
      if (!(e instanceof Refused)) throw e;
      say(e.message, 'bad');
    }
    setBusy(false);
  };
  const maps = questionsOf(source.tables);
  const several = maps.length > 1;
  const approvedAt = isApproved(source.kind) ? APPROVED[source.kind] : undefined;
  const [use] = source.tables.flatMap((t) => t.usedBy);
  const wait = why ?? (syncing ? 'Wait until this copy has finished.' : undefined);
  return (
    <>
      <Head
        title={source.name}
        above={above}
        actions={
          <>
            <Status source={source} />
            {source.kind === 'file' ? (
              <Button icon={FileUp} why={wait} onClick={() => setOpen('file')}>
                Replace the file
              </Button>
            ) : (
              <Button icon={Refresh} why={wait} busy={busy && !open} onClick={sync}>
                Sync now
              </Button>
            )}
            <Menu
              button={{ icon: Ellipsis, label: 'More' }}
              items={[
                { label: 'Rename', icon: Pencil, onSelect: () => setOpen('rename'), why },
                ...(source.kind === 'file'
                  ? []
                  : source.kind === 'hubspot'
                    ? [{ label: 'Open HubSpot', icon: Flow, onSelect: () => router.push(`/w/${workspace.id}/hubspot`) }]
                    : [
                        {
                          label: again(source.kind),
                          icon: Key,
                          onSelect: () => setOpen('sign-in'),
                          why: wait,
                        },
                      ]),
                'line',
                {
                  label: 'Remove source',
                  icon: Trash,
                  onSelect: () => setOpen('remove'),
                  why,
                },
              ]}
            />
          </>
        }
      >
        {KINDS[source.kind]}
        {source.detail && `, ${source.detail}`}.{' '}
        {source.syncedAt
          ? `Last synced ${ago(source.syncedAt)}.`
          : syncing
            ? 'Its first copy is being made.'
            : 'Nothing has been copied yet.'}
        {why && ' You can look at it here, but not change it.'}
      </Head>
      <p className="sr" role="status">
        Status: {STATUS[source.status].words}
      </p>
      {problem && <Message tone="bad">{problem.message}</Message>}
      {source.change ? (
        <Changed key={source.change.id} source={source} change={source.change} done={read} />
      ) : (
        source.problem && (
          <Message
            tone={source.status === 'failed' ? 'bad' : 'warn'}
            title={`${source.problem.title}.`}
            actions={
              waiting || ((approvedAt || source.kind === 'link') && !source.ended) ? (
                <Button small why={why} busy={busy && !open} onClick={sync}>
                  Try now
                </Button>
              ) : (
                (source.kind === 'hubspot' && <OpenHubSpot small />) ||
                (source.hidden && (
                  <Button small why={why} busy={busy && !open} onClick={partly}>
                    Copy the rows it sees
                  </Button>
                )) ||
                (source.ended && (
                  <Button small why={why} onClick={() => setOpen('sign-in')}>
                    {again(source.kind)}
                  </Button>
                ))
              )
            }
          >
            {source.problem.text}
            {waiting && ' ChurnGrid tries again by itself, up to three times.'}
          </Message>
        )
      )}
      <Card title="Columns" flush>
        {source.tables.length > 1 ? (
          <Tabs
            label="Tables"
            tabs={source.tables.map((t) => ({
              id: t.id,
              title: t.label,
              content: <Columns source={source} table={t} done={read} />,
            }))}
          />
        ) : (
          source.tables.map((t) => <Columns key={t.id} source={source} table={t} done={read} />)
        )}
      </Card>
      <div className="cols">
        <Card title="Copies" about="Each is dated. Only erasing a record changes one." flush>
          {source.copies.length === 0 ? (
            <p className="muted inset">{syncing ? 'The first copy is being made.' : 'No copy has been made yet.'}</p>
          ) : (
            <Table
              label="Dated copies"
              dense
              rows={source.copies}
              rowKey={(c) => c.id}
              columns={[
                { title: 'Copy', cell: (c) => `v${c.number}` },
                { title: 'Taken', cell: (c) => moment(c.at) },
                {
                  title: 'Rows',
                  number: true,
                  cell: (c) => (
                    <>
                      {number(c.rows)}
                      {c.erased > 0 && <div className="muted small">{many(c.erased, 'record')} erased</div>}
                    </>
                  ),
                },
                { title: 'Shape', cell: (c) => `v${c.shape}` },
                {
                  title: 'Fingerprint',
                  cell: (c) => <code title={c.fingerprint}>{c.fingerprint.slice(0, 12)}</code>,
                },
              ]}
            />
          )}
        </Card>
        <Card title="Shape history" about="Every time the columns changed." flush>
          <ul className="list">
            {source.shapes.map((s) => (
              <li key={s.number}>
                <strong>v{s.number}</strong>
                <div className="grow">
                  {s.change}
                  <div className="muted small">
                    {moment(s.at)}, {s.person}
                  </div>
                </div>
              </li>
            ))}
          </ul>
        </Card>
      </div>
      {source.kind !== 'file' && <Schedule source={source} done={read} />}
      <Replace open={open === 'file'} source={source} onClose={() => setOpen(undefined)} done={read} />
      <Reconnect
        open={open === 'sign-in'}
        source={source}
        approved={approved}
        onClose={() => {
          setOpen(undefined);
          setApproved('');
        }}
        done={read}
      />
      <Rename open={open === 'rename'} source={source} onClose={() => setOpen(undefined)} done={read} />
      <Dialog
        open={open === 'remove'}
        onClose={() => setOpen(undefined)}
        title={`Remove ${source.name}?`}
        about={`Its copies are deleted after 30 days. ${approvedAt ? `ChurnGrid can no longer read ${approvedAt} through it, and ends its approval there unless another source uses the same ${source.kind === 'sheets' ? 'Google account' : 'company'}. ` : ''}The audit trail stays.`}
        footer={
          <>
            <Button onClick={() => setOpen(undefined)}>Cancel</Button>
            <Button
              kind="danger"
              busy={busy}
              why={
                maps.length === 0
                  ? undefined
                  : several
                    ? 'Data maps use this source. Change them first.'
                    : 'A data map uses this source. Change the map first.'
              }
              onClick={remove}
            >
              Remove
            </Button>
          </>
        }
      >
        {maps.length > 0 && (
          <Message
            tone="warn"
            title={several ? 'Data maps use this source.' : 'A data map uses this source.'}
            actions={
              <Link className="btn sm" href={`/w/${workspace.id}/map?question=${use?.goal}`}>
                Open the data map
              </Link>
            }
          >
            {several
              ? `The maps of ${maps.join(' and ')} take columns from it. Change them and save them`
              : `The map of ${maps[0]} takes columns from it. Change the map and save it`}
            , and then remove the source.
          </Message>
        )}
      </Dialog>
    </>
  );
}

/** How often it is copied by itself (FR-45). */
function Schedule({ source, done }: { source: SourcePage; done: () => Promise<void> }) {
  const { me, organisation } = useHere();
  const at = useAt();
  const say = useToast();
  const { every, dueAt, status, kind } = source;
  const [busy, setBusy] = useState(false);
  const change = async (to: string) => {
    setBusy(true);
    try {
      await ask(`${at}/sources/schedule`, { id: source.id, every: to }, me.token);
      await done();
      say('Schedule saved');
    } catch (e) {
      if (!(e instanceof Refused)) throw e;
      say(e.message, 'bad');
    }
    setBusy(false);
  };
  const next =
    every === 'hand'
      ? 'Copied only when somebody presses “Sync now”.'
      : dueAt
        ? `Next on ${momentHere(dueAt)}, UK time.`
        : status === 'syncing'
          ? 'It goes on once this copy is finished.'
          : status === 'changed'
            ? 'Paused until the change is settled.'
            : kind === 'hubspot'
              ? 'Paused until it can be read again. Press “Sync now” once HubSpot is connected.'
              : `Paused until it can be read again. Choose “${again(source.kind)}” under “More”, or press “Sync now” once it works.`;
  return (
    <Card title="Schedule">
      <div className="fields even">
        <Field label="Copy the tables" hint={next}>
          <Dropdown
            value={every}
            disabled={busy}
            why={can(organisation.role, 'build') ? undefined : whoCan('build')}
            options={Object.entries(EVERY)
              // Accounting systems allow only so many calls in a day
              .filter(([value]) => value !== 'hour' || !isBooks(source.kind))
              .map(([value, label]) => ({ value, label }))}
            onChange={change}
          />
        </Field>
      </div>
    </Card>
  );
}

function Columns({ source, table: t, done }: { source: SourcePage; table: SourceTable; done: () => Promise<void> }) {
  const { organisation } = useHere();
  const erased = t.blocked - t.alike;
  const notes = [
    t.leftOut.length > 0 && `Not copied: ${t.leftOut.join(', ')}.`,
    t.skipped > 0 &&
      `${many(t.skipped, 'row')} had more values than headings and ${t.skipped === 1 ? 'was' : 'were'} left out.`,
    t.shortened > 0 && `${many(t.shortened, 'long value')} cut to 4,000 characters.`,
    erased > 0 &&
      `${many(erased, 'row')} left out because ${erased === 1 ? 'it is about a record that was' : 'they are about records that were'} erased here. Delete ${erased === 1 ? 'it' : 'them'} in the source too.`,
    t.alike > 0 &&
      `${many(t.alike, 'row')} left out because the ID is nearly that of a record that was erased here. If it is the same one, delete it in the source too. If it is somebody else, an Owner or Admin can let it in under Privacy.`,
    t.later > 0 &&
      `Another system has sent something about ${many(t.later, 'record')}. It counts in scores, but is not shown here. The next copy that has a record replaces what was sent about it, so change the source too.${can(organisation.role, 'privacy') ? '' : ' An Owner or Admin can discard those that no copy has.'}`,
  ].filter(Boolean);
  return (
    <>
      <Table
        label={`Columns of ${t.label}`}
        dense
        rows={t.columns}
        rowKey={(c) => c.name}
        columns={[
          { title: 'Column', cell: (c) => <strong className="wrap">{c.name}</strong> },
          { title: 'Holds', cell: (c) => TYPES[c.type] },
          { title: 'Blank', cell: (c) => (c.blank === null || t.rows === null ? '–' : share(c.blank, t.rows)) },
          {
            title: 'Different values',
            number: true,
            cell: (c) => (c.distinct === null ? '–' : `${number(c.distinct)}${c.more ? '+' : ''}`),
          },
          {
            title: 'Examples',
            wide: true,
            cell: (c) => (
              <span className="muted wrap">
                {c.examples.map((e) => e.slice(0, 34)).join(', ') || '–'}
                {c.misfits > 0 && (
                  <span className="line small">
                    {many(c.misfits, 'value')} did not fit and {c.misfits === 1 ? 'is' : 'are'} blank
                  </span>
                )}
              </span>
            ),
          },
        ]}
      />
      {notes.length > 0 && <p className="muted small inset">{notes.join(' ')}</p>}
      {t.sight && (
        <div className="inset">
          <Message tone={t.sight === 'unknown' ? 'info' : 'warn'}>{SIGHT[t.sight]}</Message>
        </div>
      )}
      {/* A newer copy can have some of them */}
      {can(organisation.role, 'privacy') && <SentAlone key={source.syncedAt} table={t} done={done} />}
      <Noted source={source} table={t} done={done} />
    </>
  );
}

interface Part {
  open: boolean;
  source: SourcePage;
  onClose: () => void;
  done: () => Promise<void>;
}
function Rename({ open, source, onClose, done }: Part) {
  const { me } = useHere();
  const at = useAt();
  const say = useToast();
  const form = useRef<HTMLFormElement>(null);
  const { busy, faults, message, run } = useForm(form);
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Rename source"
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button kind="primary" type="submit" form="rename" busy={busy}>
            Save
          </Button>
        </>
      }
    >
      <form
        id="rename"
        ref={form}
        className="stack"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          const { name = '' } = valuesOf(form.current);
          run(async () => {
            await ask(`${at}/sources/rename`, { id: source.id, name }, me.token);
            onClose();
            say(`Now called ${name.trim()}`);
            await done();
          });
        }}
      >
        {message && <Message tone="bad">{message}</Message>}
        <Field label="Name" error={faults.name}>
          <TextField name="name" defaultValue={source.name} maxLength={120} data-first />
        </Field>
      </form>
    </Dialog>
  );
}

/** Another address or another sign-in. Its tables were settled before, so it is used as soon as it works. */
function Reconnect({ open, source, approved, onClose, done }: Part & { approved: string }) {
  const { me } = useHere();
  const at = useAt();
  const say = useToast();
  const database = useDatabase();
  const [after, setAfter] = useState<{ field: string; message: string }>();
  const { connection, resume, drop } = database;
  useEffect(() => {
    if (approved) resume(approved).catch((e: Refused) => setAfter({ field: '', message: e.message }));
  }, [approved, resume]);
  const ready = open && connection?.status === 'ready' ? connection.id : '';
  const id = source.id;
  const { kind } = source;
  const approvedAt = isApproved(kind) ? APPROVED[kind] : undefined;
  const what = kind === 'link' ? 'link' : 'sign-in';
  const asked = useRef('');
  useEffect(() => {
    if (!ready || asked.current === ready) return;
    asked.current = ready;
    ask(`${at}/sources/reconnect`, { id, connection: ready }, me.token).then(
      async () => {
        drop(true);
        setAfter(undefined);
        onClose();
        say(
          approvedAt
            ? `${approvedAt} is connected again, and ${isBooks(kind) ? 'the invoices are' : 'the sheet is'} being copied`
            : `The new ${what} works, and the tables are being copied`,
        );
        await done();
      },
      (e: Refused) => {
        drop();
        setAfter(e.problem.errors?.[0] ?? { field: 'host', message: e.message });
      },
    );
  }, [ready, at, id, approvedAt, kind, what, me.token, drop, onClose, say, done]);
  const close = () => {
    drop();
    setAfter(undefined);
    onClose();
  };
  return (
    <Dialog
      open={open}
      onClose={close}
      wide
      title={approvedAt ? `Connect ${approvedAt} again` : again(kind)}
      about={`${kind === 'sage' ? `Sign in to Sage as somebody who can open only “${source.detail}”.` : approvedAt ? `Choose “${source.detail}” there.` : 'It is tried first, and must lead to the same tables.'} The copies so far stay as they are.`}
      footer={<Button onClick={close}>Close</Button>}
    >
      {isApproved(kind) ? (
        <ApprovalForm kind={kind} database={database} source={id} after={after?.message} />
      ) : kind === 'link' ? (
        <LinkForm database={database} after={after?.message} />
      ) : (
        kind !== 'file' && <DatabaseForm kind={kind} database={database} source={id} after={after} />
      )}
    </Dialog>
  );
}

/** A newer version of the same file. There is nothing to choose, because its columns were settled before. */
function Replace({ open, source, onClose, done }: Part) {
  const { me } = useHere();
  const at = useAt();
  const say = useToast();
  const file = useFile();
  const [fault, setFault] = useState('');
  const { upload, drop } = file;
  const ready = open && upload?.status === 'ready' ? upload.id : '';
  const id = source.id;
  // Once, as soon as it has been read
  const asked = useRef('');
  useEffect(() => {
    if (!ready || asked.current === ready) return;
    asked.current = ready;
    ask(`${at}/sources/replace`, { id, upload: ready }, me.token).then(
      async () => {
        drop(true);
        onClose();
        say('The new file is being copied');
        await done();
      },
      (e: Refused) => {
        drop();
        setFault(e.problem.errors?.[0]?.message ?? e.message);
      },
    );
  }, [ready, at, id, me.token, drop, onClose, say, done]);
  const close = () => {
    drop();
    setFault('');
    onClose();
  };
  return (
    <Dialog
      open={open}
      onClose={close}
      wide
      title="Replace the file"
      about={`A newer version of ${source.detail || 'the file'}, with the same tables and columns. The copies so far stay as they are.`}
      footer={<Button onClick={close}>Close</Button>}
    >
      <div className="stack">
        {fault && !file.sending && !upload && <Message tone="bad">{fault}</Message>}
        {ready ? <Moment /> : <FileSteps file={file} />}
      </div>
    </Dialog>
  );
}
