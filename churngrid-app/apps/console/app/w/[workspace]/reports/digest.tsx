'use client';
import {
  can,
  capital,
  DAYS,
  DIGEST_BANDS,
  type DigestSettings,
  LISTED,
  MAIL_GROUPS,
  type Question,
  TIMES,
  whoCan,
} from '@churngrid/contract';
import {
  Badge,
  Button,
  Card,
  Dropdown,
  Empty,
  Field,
  Message,
  Pager,
  SearchBox,
  Table,
  Toggle,
  useToast,
} from '@churngrid/ui';
import { CircleAlert, CircleCheck, Clock, Mail, Search, Users } from '@churngrid/ui/icons';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { useAt } from '../../../../lib/add-file.tsx';
import { ask, Refused } from '../../../../lib/ask.ts';
import { Moment } from '../../../../lib/frame.tsx';
import { useOf } from '../../../../lib/goals.tsx';
import { useHere } from '../../../../lib/inside.tsx';
import { useLive } from '../../../../lib/live.ts';
import { many, number } from '../../../../lib/sources.ts';
import { ago, momentHere } from '../../../../lib/time.ts';

interface Manager {
  manager: string;
  found: number;
  how: keyof typeof HOW;
  person: string | null;
  stopped: boolean;
}
interface DigestPage {
  goal: { id: string; question: Question };
  settings: DigestSettings;
  next: string | null;
  emails: number;
  scored: boolean;
  mail: boolean;
  /** Those who need a decision first, and how many of them and of all there are. */
  managers: Manager[];
  waiting: number;
  all: number;
  people: { id: string; name: string; email: string }[];
  sent: { id: string; at: string; person: string; test: boolean; records: number | null; how: keyof typeof SENT }[];
  working: boolean;
}
const HOW = {
  name: { tone: 'ok', icon: CircleCheck, words: 'Same name' },
  chosen: { tone: 'ok', icon: CircleCheck, words: 'Chosen' },
  off: { words: 'Not sent' },
  nobody: { tone: 'warn', icon: CircleAlert, words: 'No account' },
  several: { tone: 'warn', icon: CircleAlert, words: 'Several have this name' },
  away: { tone: 'warn', icon: CircleAlert, words: 'Person not active' },
} as const;
const SENT = {
  sent: { tone: 'ok', icon: CircleCheck, words: 'Sent' },
  waiting: { tone: 'info', icon: Clock, words: 'On its way' },
  refused: { tone: 'bad', icon: CircleAlert, words: 'Not taken by the mail server' },
  late: { tone: 'bad', icon: CircleAlert, words: 'Not sent in time' },
  stopped: { words: 'Stopped before it was sent' },
} as const;
/** What the server lists of what was sent. */
const KEPT = 200;
/** Rows on one page of a table. */
const SIZE = 10;
const NOBODY = 'none';

/** The weekly digest (FR-149). */
export function Digest() {
  const { workspace, to, organisation, me } = useHere();
  const at = useAt();
  const say = useToast();
  const { page, problem, busy, doing } = useLive<DigestPage>(useOf()('digest'));
  const [shown, setShown] = useState('');
  const [from, setFrom] = useState(0);
  const [words, setWords] = useState('');
  const [turned, setTurned] = useState(0);
  const first = useRef<string[]>(undefined);
  if (!page) return problem ? <Message tone="bad">{problem}</Message> : <Moment />;
  const { goal, settings, managers, people, sent } = page;
  const { noun, nouns } = goal.question;
  const why = can(organisation.role, 'config') ? undefined : whoCan('config');
  const send = (path: string, form: object, words: string) =>
    doing(path, async () => {
      try {
        await ask(`${at}/digest${path}`, { goal: goal.id, ...form }, me.token);
        say(words);
      } catch (e) {
        if (!(e instanceof Refused)) throw e;
        say(e.message, 'bad');
      }
    });
  const set = (change: Partial<DigestSettings>, words = 'Saved') => send('', change, words);
  const wrong = problem && <Message tone="bad">{problem}</Message>;
  if (!page.scored || managers.length === 0)
    return (
      <>
        {wrong}
        <Card title="Weekly digest">
          {page.scored ? (
            <Empty
              icon={Users}
              title="No account managers yet"
              actions={
                <Link className="btn primary" href={to('map')}>
                  Open the data map
                </Link>
              }
            >
              Choose in the data map which column says who looks after each {noun}. The digest can go out once everyone
              has been scored again.
            </Empty>
          ) : (
            <Empty
              icon={Mail}
              title="Nobody is scored yet"
              actions={
                <Link className="btn primary" href={to('overview')}>
                  See what is next
                </Link>
              }
            >
              Once a version is live, each account manager can get an email every week with their own riskiest {nouns}.
            </Empty>
          )}
        </Card>
      </>
    );
  // Everybody stays where they were when the page opened, or a row would jump away as somebody decides about it
  first.current ??= managers.map((m) => m.manager);
  const places = new Map(first.current.map((name, n) => [name, n]));
  const placeOf = (m: Manager) => places.get(m.manager) ?? places.size;
  const order = managers.toSorted((a, b) => placeOf(a) - placeOf(b));
  const searched = words.trim().toLowerCase();
  const found = order.filter((m) => m.manager.toLowerCase().includes(searched));
  const current = managers.some((m) => m.manager === shown)
    ? shown
    : ((managers.find((m) => m.person && m.found > 0) ?? managers.find((m) => m.person) ?? managers[0])?.manager ?? '');
  return (
    <>
      {wrong}
      {!page.mail && (
        <Message tone="warn" title="ChurnGrid cannot send email here yet.">
          Whoever runs ChurnGrid for you has to set up a mail server first. Until then nothing goes out.
        </Message>
      )}
      {settings.on && page.waiting > 0 && (
        <Message
          tone="warn"
          title={`Nobody gets the list of ${many(page.waiting, 'account manager', 'account managers')}.`}
        >
          Nobody active has their name, or several people do, or whoever was chosen is not active any more. Invite them
          under the same name as in your data, or choose below who gets their list.
        </Message>
      )}
      <div className="cols">
        <div className="stack">
          <Card
            title="Weekly digest"
            about={
              !page.next
                ? 'Switched off. Nobody is emailed.'
                : page.mail
                  ? `Next on ${momentHere(page.next)}, to ${many(page.emails, 'person', 'people')}, going by the latest scores.`
                  : 'Switched on, but nothing goes out until ChurnGrid can send email.'
            }
          >
            <div className="stack">
              <Toggle
                checked={settings.on}
                why={why}
                onChange={(on) => set({ on }, `The weekly digest is ${on ? 'on' : 'off'}`)}
              >
                Email each account manager their own riskiest {nouns}
              </Toggle>
              <div className="fields">
                <Field label="Day">
                  <Dropdown
                    value={settings.day}
                    why={why}
                    options={DAYS}
                    onChange={(day) => set({ day: day as DigestSettings['day'] })}
                  />
                </Field>
                <Field label="Time" hint="UK time.">
                  <Dropdown
                    value={settings.time}
                    why={why}
                    options={TIMES}
                    onChange={(time) => set({ time: time as DigestSettings['time'] })}
                  />
                </Field>
                <Field label={`${capital(nouns)} in each email`}>
                  <Dropdown
                    value={String(settings.many)}
                    why={why}
                    options={LISTED.map(String)}
                    onChange={(n) => set({ many: Number(n) as DigestSettings['many'] })}
                  />
                </Field>
                <Field label="Include">
                  <Dropdown
                    value={settings.band}
                    why={why}
                    options={Object.entries(DIGEST_BANDS).map(([value, label]) => ({ value, label }))}
                    onChange={(band) => set({ band: band as DigestSettings['band'] })}
                  />
                </Field>
              </div>
              <Toggle checked={settings.skip} why={why} onChange={(skip) => set({ skip })}>
                Send nothing when there is nothing to look at
              </Toggle>
              <Toggle checked={settings.names} why={why} onChange={(names) => set({ names })}>
                Show names. Email is easy to forward, so you can send IDs only
              </Toggle>
            </div>
          </Card>
          <Card
            title="Who gets it"
            about={`Matched by the name in your data. Each person gets only the ${nouns} of the account managers beside their name.${
              page.all > managers.length
                ? ` Only ${number(managers.length)} of ${number(page.all)} are listed here, and all are matched.`
                : ''
            }`}
            actions={
              page.waiting > 0 &&
              can(organisation.role, 'team') && (
                <Link className="btn sm" href={`/w/${workspace.id}/team`}>
                  Invite someone
                </Link>
              )
            }
            flush
          >
            {order.length > SIZE && (
              <div className="filters inset">
                <SearchBox
                  label="Search account managers"
                  value={words}
                  onChange={(typed) => {
                    setWords(typed);
                    setFrom(0);
                  }}
                />
                <p className="sr" role="status">
                  {many(found.length, 'account manager')} found
                </p>
              </div>
            )}
            {found.length === 0 ? (
              <Empty icon={Search} title="No matches">
                No account manager in your data has this in their name.
              </Empty>
            ) : (
              <Table
                label="Account managers"
                rows={found.slice(from * SIZE, (from + 1) * SIZE)}
                rowKey={(m) => m.manager}
                columns={[
                  {
                    title: 'Account manager',
                    cell: (m) => (
                      <>
                        <strong className="wrap">{m.manager}</strong>
                        <div className="muted small">
                          {number(m.found)} {m.found === 1 ? noun : nouns}
                          {settings.band !== 'all' && ' to look at'}
                        </div>
                      </>
                    ),
                  },
                  {
                    title: 'Sent to',
                    wide: true,
                    cell: (m) => (
                      <Dropdown
                        label={`Who gets the list of ${m.manager}`}
                        value={m.how === 'off' ? NOBODY : m.how === 'chosen' ? (m.person ?? '') : ''}
                        why={why}
                        options={optionsFor(m, people)}
                        onChange={(person) => send('/people', { manager: m.manager, person: person || null }, 'Saved')}
                      />
                    ),
                  },
                  {
                    title: 'Status',
                    cell: (m) => {
                      if (m.stopped) return <Badge>Switched it off</Badge>;
                      const { words, ...look } = HOW[m.how];
                      // Anybody can choose the name that they have here, so an address says more
                      const email = m.how === 'name' && people.find((p) => p.id === m.person)?.email;
                      return (
                        <>
                          <Badge {...look}>{words}</Badge>
                          {email && <div className="muted small wrap">{email}</div>}
                        </>
                      );
                    },
                  },
                ]}
              />
            )}
            <Pager page={from} size={SIZE} total={found.length} onPage={setFrom} />
          </Card>
        </div>
        <div className="stack">
          <Preview
            page={page}
            manager={current}
            choose={setShown}
            busy={busy === '/test'}
            why={why ?? (page.mail ? undefined : 'ChurnGrid cannot send email here yet.')}
            test={() => send('/test', { manager: current }, `A test is on its way to ${me.email}`)}
          />
          <Card
            title="Sent"
            about={`The newest ${KEPT} of the last 90 days. In each week, any that did not arrive come first. What was in them is not kept.`}
            flush={sent.length > 0}
          >
            {sent.length === 0 ? (
              <Empty icon={Mail} title="Nothing sent yet">
                Everyone can switch theirs off in Your account, under “{MAIL_GROUPS.digest}”.
              </Empty>
            ) : (
              <Table
                label="Emails"
                dense
                rows={sent.slice(turned * SIZE, (turned + 1) * SIZE)}
                rowKey={(s) => s.id}
                columns={[
                  { title: 'To', cell: (s) => <span className="wrap">{s.person}</span> },
                  { title: 'When', cell: (s) => ago(s.at) },
                  { title: 'Kind', cell: (s) => (s.test ? 'Test' : 'Weekly') },
                  {
                    title: capital(nouns),
                    number: true,
                    cell: (s) =>
                      s.records === null ? (
                        <span className="muted">{s.how === 'waiting' ? 'Not yet' : 'None'}</span>
                      ) : (
                        number(s.records)
                      ),
                  },
                  {
                    title: 'Status',
                    cell: (s) => {
                      const { words, ...look } = SENT[s.how];
                      return <Badge {...look}>{words}</Badge>;
                    },
                  },
                ]}
              />
            )}
            <Pager page={turned} size={SIZE} total={sent.length} onPage={setTurned} />
          </Card>
        </div>
      </div>
    </>
  );
}

/** By name comes first, because that is how it is until somebody chooses. */
function optionsFor({ how, person }: Manager, people: DigestPage['people']) {
  const same = how === 'name' ? people.find((p) => p.id === person) : undefined;
  const byName = same?.name ?? (how === 'chosen' || how === 'off' ? 'Whoever has the same name' : 'Nobody yet');
  return [
    { value: '', label: byName, ...(same ? { note: same.email } : {}) },
    { value: NOBODY, label: 'Do not send' },
    ...people.filter((p) => p !== same).map(({ id, name, email }) => ({ value: id, label: name, note: email })),
  ];
}

/** Why the email that is shown does not go out. */
const NOT_SENT = {
  off: 'somebody chose not to send this list.',
  waits: 'nobody is chosen yet.',
  stopped: 'they switched it off in their account.',
  empty: 'there is nothing to look at this week.',
};
interface Mailed {
  to: string | null;
  why: keyof typeof NOT_SENT | null;
  subject: string;
  text: string;
}
/** The email exactly as it would go out now. */
function Preview(props: {
  page: DigestPage;
  manager: string;
  choose: (manager: string) => void;
  busy: boolean;
  why: string | undefined;
  test: () => void;
}) {
  const at = useAt();
  const { page, manager, choose, busy, why, test } = props;
  // With what was asked for, so that nobody sees an old email under a new name
  const [answer, setAnswer] = useState<{ query: string; mail?: Mailed; fault?: string }>();
  const query = `${new URLSearchParams({ goal: page.goal.id, manager })}`;
  const { mail, fault } = answer?.query === query ? answer : {};
  // biome-ignore lint/correctness/useExhaustiveDependencies: it looks different after every change on the page
  useEffect(() => {
    let here = true;
    ask<Mailed>(`${at}/digest/preview?${query}`).then(
      (got) => here && setAnswer({ query, mail: got }),
      (e: Refused) => here && setAnswer({ query, fault: e.message }),
    );
    return () => {
      here = false;
    };
  }, [at, query, page]);
  return (
    <Card title="What it looks like">
      <div className="stack">
        <Field label="Whose email to show">
          <Dropdown value={manager} options={page.managers.map((m) => m.manager)} onChange={choose} />
        </Field>
        {mail?.why && <Message tone="info">Not sent: {NOT_SENT[mail.why]}</Message>}
        {fault && <Message tone="bad">{fault}</Message>}
        {!mail && !fault && <Moment />}
        {mail && (
          <article className="mail" aria-label="The email">
            <dl>
              <dt>To</dt>
              <dd>{mail.to ?? 'Nobody yet'}</dd>
              <dt>Subject</dt>
              <dd>
                <strong>{mail.subject}</strong>
              </dd>
            </dl>
            <p className="letter">{mail.text}</p>
          </article>
        )}
        <div>
          <Button why={why} busy={busy} onClick={test}>
            Send me a test
          </Button>
        </div>
      </div>
    </Card>
  );
}
