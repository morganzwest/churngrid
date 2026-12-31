'use client';
import { AUDIT_GROUPS, type AuditGroup, capital, whoCan } from '@churngrid/contract';
import {
  Badge,
  Button,
  Card,
  Code,
  Dialog,
  Empty,
  Filters,
  Head,
  KeyValues,
  LinkButton,
  Message,
  SearchBox,
  Table,
  Tabs,
  useToast,
} from '@churngrid/ui';
import { Download, Ledger, Lock, Search, Shield } from '@churngrid/ui/icons';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { ask, Refused, save } from '../../../../lib/ask.ts';
import { Moment } from '../../../../lib/frame.tsx';
import { useHere } from '../../../../lib/inside.tsx';
import { many, number } from '../../../../lib/sources.ts';
import { moment } from '../../../../lib/time.ts';

interface Entry {
  seq: number;
  at: string;
  type: string;
  group: AuditGroup;
  who: string;
  about: string | null;
  text: string;
  ref: string | null;
  goal: string | null;
  detail: Record<string, unknown> | null;
  detailRemoved: boolean;
  actor: { kind: string; id: string; route: string; address: string | null };
  prev: string;
  hash: string;
}
interface Checked {
  ok: boolean;
  entries: number;
  brokenAt: number | null;
  reason: string | null;
  head: string | null;
  outside: 'same' | 'changed' | 'none' | 'unreachable';
}
const ANY = { group: '', actor: '', days: '', search: '' };
const DAYS = [
  { value: '', label: 'Any time' },
  { value: '1', label: 'Last day' },
  { value: '7', label: 'Last 7 days' },
  { value: '30', label: 'Last 30 days' },
  { value: '365', label: 'Last year' },
];
/** Only what was chosen. */
const given = (all: Record<string, string>) => Object.fromEntries(Object.entries(all).filter(([, v]) => v));

export function Screen() {
  const { organisation, workspace } = useHere();
  const at = `/organisations/${organisation.id}`;
  return (
    <>
      <Head title="Audit trail">
        Who did what, when, and from where. Entries can be added but never edited: each one carries the fingerprint of
        the one before, so a change anywhere breaks the chain.
      </Head>
      <Tabs
        label="Which trail"
        tabs={[
          {
            id: 'workspace',
            title: 'This workspace',
            content: <Trail key={workspace.id} at={`${at}/workspaces/${workspace.id}`} name={workspace.name} />,
          },
          {
            id: 'organisation',
            title: 'Organisation and sign-ins',
            content: <Trail key={organisation.id} at={at} name={organisation.name} />,
          },
        ]}
      />
    </>
  );
}

function Trail({ at, name }: { at: string; name: string }) {
  const { me, workspace, goals } = useHere();
  // Where there is one question, everything is about it
  const nameOf = (id: string | null) => (goals.length > 1 ? goals.find((g) => g.id === id)?.question.name : undefined);
  const say = useToast();
  const [filter, setFilter] = useState(ANY);
  const [typed, setTyped] = useState('');
  /** Where each page began, so that "Newer" can go back. */
  const [pages, setPages] = useState<number[]>([]);
  const [found, setFound] = useState<{ entries: Entry[]; more: boolean }>();
  const [people, setPeople] = useState<{ id: string; name: string }[]>([]);
  const [problem, setProblem] = useState<Refused>();
  const [checked, setChecked] = useState<Checked>();
  const [busy, setBusy] = useState('');
  const [open, setOpen] = useState<Entry>();
  const [again, setAgain] = useState(0);
  const before = pages.at(-1);
  const choose = (change: Partial<typeof ANY>) => {
    setFilter((now) => ({ ...now, ...change }));
    setPages([]);
  };
  // Waits until the typing stops
  useEffect(() => {
    if (typed.trim() === filter.search) return;
    const wait = setTimeout(() => {
      setFilter((now) => ({ ...now, search: typed.trim() }));
      setPages([]);
    }, 300);
    return () => clearTimeout(wait);
  }, [typed, filter.search]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `again` only asks for the same page once more
  useEffect(() => {
    // An answer that arrives after a newer question is thrown away
    let wanted = true;
    const query = new URLSearchParams(given({ ...filter, before: before ? String(before) : '' }));
    ask<{ entries: Entry[]; more: boolean }>(`${at}/audit?${query}`).then(
      (answer) => {
        if (!wanted) return;
        setFound(answer);
        setProblem(undefined);
      },
      (e: Refused) => wanted && setProblem(e),
    );
    return () => {
      wanted = false;
    };
  }, [at, filter, before, again]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: somebody new may be in it after a change
  useEffect(() => {
    ask<{ people: typeof people }>(`${at}/audit/people`).then(
      (a) => setPeople(a.people),
      () => {},
    );
  }, [at, again]);

  const run = async (what: string, work: () => Promise<void>) => {
    setBusy(what);
    try {
      await work();
    } catch (e) {
      if (!(e instanceof Refused)) throw e;
      say(e.message, 'bad');
    } finally {
      setBusy('');
      setPages([]);
      setAgain((n) => n + 1);
    }
  };
  const check = () => run('check', async () => setChecked(await ask<Checked>(`${at}/audit/check`, {}, me.token)));
  const copy = () =>
    run('copy', async () => {
      const today = new Date().toISOString().slice(0, 10);
      await save(`${at}/audit/copy`, given(filter), me.token, `churngrid-audit-${today}.jsonl`);
      say('Saved. The copy is written down in the trail too');
    });

  if (problem?.problem.status === 403)
    return (
      <Card>
        <Empty
          icon={Lock}
          title="Your role cannot open this"
          actions={
            <Link className="btn" href={`/w/${workspace.id}/overview`}>
              Back to the overview
            </Link>
          }
        >
          {whoCan('audit')} This attempt was written down.
        </Empty>
      </Card>
    );
  const filtered = Object.values(filter).some(Boolean);
  const clear = () => {
    setTyped('');
    choose(ANY);
  };
  return (
    <div className="stack">
      <div className="row">
        <Button icon={Shield} busy={busy === 'check'} onClick={check}>
          Check the chain
        </Button>
        <Button icon={Download} busy={busy === 'copy'} onClick={copy}>
          {filtered ? 'Download all that match' : 'Download all entries'}
        </Button>
      </div>
      {/* What is wrong is an alert by itself */}
      <div role="status" className={checked?.ok ? undefined : 'sr'}>
        {checked?.ok && <Result checked={checked} />}
      </div>
      {checked && !checked.ok && <Result checked={checked} />}
      {problem && <Message tone="bad">{problem.message}</Message>}
      <Card title={name} flush>
        <Filters
          onClear={clear}
          filters={[
            {
              label: 'Kind',
              value: filter.group,
              onChange: (group) => choose({ group }),
              options: [
                { value: '', label: 'Any kind' },
                ...Object.keys(AUDIT_GROUPS).map((g) => ({ value: g, label: g })),
              ],
            },
            {
              label: 'Person',
              value: filter.actor,
              onChange: (actor) => choose({ actor }),
              options: [{ value: '', label: 'Anyone' }, ...people.map((p) => ({ value: p.id, label: p.name }))],
            },
            { label: 'When', value: filter.days, onChange: (days) => choose({ days }), options: DAYS },
          ]}
        >
          <SearchBox label="Search the audit trail" value={typed} onChange={setTyped} />
        </Filters>
        <p className="sr" role="status">
          {found &&
            (found.entries[0]
              ? `${many(found.entries.length, 'entry', 'entries')} shown. The newest is number ${number(found.entries[0].seq)}.`
              : 'Nothing was found.')}
        </p>
        {!found && !problem && <Moment />}
        {found?.entries.length === 0 &&
          (filtered ? (
            <Empty icon={Search} title="No matches" actions={<Button onClick={clear}>Clear filters</Button>}>
              Try fewer filters.
            </Empty>
          ) : (
            <Empty icon={Ledger} title="Nothing has happened here yet">
              Everything done in this workspace will be listed. Sign-ins and team changes are under the other tab.
            </Empty>
          ))}
        {found && found.entries.length > 0 && (
          <>
            <Table<Entry>
              label="Entries"
              rows={found.entries}
              rowKey={(e) => String(e.seq)}
              onRow={setOpen}
              columns={[
                {
                  title: 'What',
                  cell: (e) => (
                    <>
                      <LinkButton onClick={() => setOpen(e)}>{e.text}</LinkButton>
                      {(e.about || nameOf(e.goal)) && (
                        <div className="muted small wrap">{[nameOf(e.goal), e.about].filter(Boolean).join(', ')}</div>
                      )}
                    </>
                  ),
                },
                {
                  title: 'Kind',
                  cell: (e) => (
                    <Badge {...(e.group === 'Refused' || e.type === 'signin.failed' ? { tone: 'warn' } : {})}>
                      {e.group}
                    </Badge>
                  ),
                },
                { title: 'Who', cell: (e) => e.who },
                { title: 'From', cell: (e) => e.actor.route },
                { title: 'When', cell: (e) => moment(e.at) },
                { title: 'No.', number: true, cell: (e) => e.seq.toLocaleString('en-GB') },
              ]}
            />
            {(pages.length > 0 || found.more) && (
              <div className="pager">
                <span>Newest first</span>
                <span className="row">
                  <Button
                    small
                    why={pages.length === 0 ? 'These are the newest' : undefined}
                    onClick={() => setPages(pages.slice(0, -1))}
                  >
                    Newer
                  </Button>
                  <Button
                    small
                    why={found.more ? undefined : 'These are the oldest'}
                    onClick={() => setPages([...pages, found.entries.at(-1)?.seq ?? 0])}
                  >
                    Older
                  </Button>
                </span>
              </div>
            )}
          </>
        )}
      </Card>
      <OneEntry entry={open} onClose={() => setOpen(undefined)} />
    </div>
  );
}

function Result({ checked }: { checked: Checked }) {
  const n = checked.entries.toLocaleString('en-GB');
  if (checked.brokenAt)
    return (
      <Message tone="bad" title={`Entry ${checked.brokenAt.toLocaleString('en-GB')} does not fit.`}>
        {checked.reason}. Everything before it is as it was written. Tell whoever runs ChurnGrid for you.
      </Message>
    );
  if (checked.outside === 'changed')
    return (
      <Message tone="bad" title="The chain differs from the copy kept outside the database.">
        The entries fit together, but they are not the ones that were there. Tell whoever runs ChurnGrid for you.
      </Message>
    );
  const outside = {
    same: 'It also agrees with the copies kept outside the database.',
    none: 'No copy has been made outside the database yet. One is made every hour.',
    unreachable: 'The copies outside the database could not be reached, so it was not compared with them.',
  }[checked.outside];
  return (
    <Message tone={checked.outside === 'unreachable' ? 'warn' : 'ok'} title={`All ${n} entries are intact.`}>
      Each fingerprint was worked out again just now. {outside}
    </Message>
  );
}

const words = (value: unknown) => {
  if (value === null) return 'None';
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  return typeof value === 'string' ? value : JSON.stringify(value);
};
/** "Before works until", for `beforeWorksUntil` and for `before_works_until`. */
const spaced = (name: string) => capital(name.replaceAll(/_|(?=[A-Z])/g, ' ').toLowerCase());
function OneEntry({ entry: e, onClose }: { entry: Entry | undefined; onClose: () => void }) {
  const { goals } = useHere();
  return (
    <Dialog open={Boolean(e)} onClose={onClose} title={e?.text ?? ''} about={e && `Entry ${e.seq}`} wide>
      {e && (
        <div className="stack">
          <KeyValues
            items={[
              ['Who', e.who],
              ['When', `${new Date(e.at).toISOString().replace('T', ' ').slice(0, 19)} UTC`],
              ['From', [e.actor.route, e.actor.address].filter(Boolean).join(', ')],
              ...(e.goal
                ? [['Question', goals.find((g) => g.id === e.goal)?.question.name ?? 'Not known here'] as const]
                : []),
              ...(e.about ? [['About', e.about] as const] : []),
              ['Type', <code key="type">{e.type}</code>],
              ...Object.entries(e.detail ?? {}).map(([k, v]) => [spaced(k), words(v)] as const),
              ...(e.detailRemoved ? [['Detail', 'Removed for a legal reason'] as const] : []),
              ['Entry before', <code key="prev">{e.prev}</code>],
              ['This entry', <code key="hash">{e.hash}</code>],
            ]}
          />
          <Code language="json">{JSON.stringify(e, null, 2)}</Code>
        </div>
      )}
    </Dialog>
  );
}
