'use client';
import {
  can,
  dayName,
  MAIL_GROUPS,
  monthName,
  type Question,
  type ReportSettings,
  reportName,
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
  Progress,
  SearchBox,
  Table,
  Toggle,
  useToast,
} from '@churngrid/ui';
import { Clock, Download, File } from '@churngrid/ui/icons';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { useAt } from '../../../../lib/add-file.tsx';
import { ask, Refused, save } from '../../../../lib/ask.ts';
import { Moment } from '../../../../lib/frame.tsx';
import { useOf } from '../../../../lib/goals.tsx';
import { useHere } from '../../../../lib/inside.tsx';
import { useLive } from '../../../../lib/live.ts';
import { ago } from '../../../../lib/time.ts';

export interface ReportRow {
  id: string;
  number: number;
  month: string;
  version: number;
  fingerprint: string;
  person: string;
  at: string;
  /** When a record was last erased from it. */
  changed: string | null;
}
interface ReportsPage {
  goal: { id: string; question: Question };
  working: { month: string; percent: number; doing: string | null; stopping: boolean } | null;
  problem: { month: string; why: string } | null;
  live: number | null;
  dated: boolean;
  months: string[];
  settings: ReportSettings;
  next: { month: string; day: string; waits: boolean } | null;
  people: { id: string; name: string; email: string; told: boolean }[];
  reports: ReportRow[];
}
const SIZE = 12;
/** More people than this are searched, and not only scrolled through. */
const FEW = 8;

/** The monthly report (FR-160). */
export function Monthly() {
  const { to, organisation, me } = useHere();
  const at = useAt();
  const say = useToast();
  const { page, problem, busy, doing } = useLive<ReportsPage>(useOf()('reports'));
  const [chosen, setChosen] = useState('');
  const [turned, setTurned] = useState(0);
  const download = useDownload();
  const was = useRef({ month: '', newest: '' });
  useEffect(() => {
    if (!page) return;
    const { month, newest } = was.current;
    const now = { month: page.working?.month ?? '', newest: page.reports[0]?.id ?? '' };
    if (month && !now.month && !page.problem)
      say(`The ${monthName(month)} report ${now.newest === newest ? 'was stopped' : 'is ready'}`);
    was.current = now;
  }, [page, say]);
  if (!page) return problem ? <Message tone="bad">{problem}</Message> : <Moment />;
  const { goal, settings, months, reports } = page;
  const { nouns, past } = goal.question;
  const why = can(organisation.role, 'config') ? undefined : whoCan('config');
  const send = (path: string, form: object, words?: string) =>
    doing(path, async () => {
      try {
        await ask(`${at}/reports/${path}`, { goal: goal.id, ...form }, me.token);
        if (words) say(words);
      } catch (e) {
        if (!(e instanceof Refused)) throw e;
        say(e.message, 'bad');
      }
    });
  const set = (change: Partial<ReportSettings>) => send('settings', change, 'Saved');
  const month = months.includes(chosen) ? chosen : months[0];
  const link = (path: string, words: string) => (
    <Link className="btn primary" href={to(path)}>
      {words}
    </Link>
  );
  const missing = !page.dated
    ? {
        title: 'This question has no monthly report',
        words: `A report counts how many ${nouns} ${past} each month, so it needs the day on which it happened. The live version learned from a column that only says yes or no. Choose a date column in the data map, train again, and put the new version live.`,
        go: link('map', 'Open the data map'),
      }
    : page.live === null
      ? {
          title: 'No version is live',
          words: `Once one is, each month can be summed up on two pages: how many ${nouns} ${past}, which are at risk, and what to expect.`,
          go: link('versions', 'See the versions'),
        }
      : null;
  return (
    <div className="stack">
      {problem && <Message tone="bad">{problem}</Message>}
      {page.working && (
        <div role="status">
          <Message
            tone="info"
            title={`The ${monthName(page.working.month)} report is being made.`}
            below={<Progress percent={page.working.percent} label="Making the report" />}
            actions={
              can(organisation.role, 'build') && (
                <Button small busy={page.working.stopping || busy === 'stop'} onClick={() => send('stop', {})}>
                  Stop
                </Button>
              )
            }
          >
            {page.working.doing ? `${page.working.doing}. ` : 'It starts in a moment. '}
            It is listed below when it is ready.
          </Message>
        </div>
      )}
      {page.problem && !page.working && (
        <Message
          tone="bad"
          title={`The ${page.problem.month ? monthName(page.problem.month) : 'monthly'} report was not made.`}
        >
          {page.problem.why}
        </Message>
      )}
      {missing ? (
        <Card title="Monthly report">
          <Empty icon={File} title={missing.title} actions={missing.go}>
            {missing.words}
          </Empty>
        </Card>
      ) : (
        <div className="cols">
          <Card
            title="Make a report"
            about="One page of answers and one of detail, for people who do not use ChurnGrid."
          >
            {month ? (
              <div className="stack">
                <Field label="Month" hint="Months that were scored near their end.">
                  <Dropdown
                    value={month}
                    options={months.map((m) => ({ value: m, label: monthName(m) }))}
                    onChange={setChosen}
                  />
                </Field>
                <Toggle checked={settings.names} why={why} onChange={(names) => set({ names })}>
                  Show the names of {nouns}. When this is off, reports have IDs instead
                </Toggle>
                <div>
                  <Button
                    kind="primary"
                    busy={page.working !== null || busy === 'make'}
                    why={can(organisation.role, 'build') ? undefined : whoCan('build')}
                    onClick={() => send('make', { month })}
                  >
                    {page.working ? 'Being made' : 'Make the report'}
                  </Button>
                </div>
              </div>
            ) : (
              <Empty icon={Clock} title="No finished month yet">
                The first report can be made after a month in which everyone was scored.
              </Empty>
            )}
          </Card>
          <Card
            title="Every month"
            about={
              !page.next
                ? 'Switched off. Reports are only made by hand.'
                : page.next.waits
                  ? `The ${monthName(page.next.month)} report waits until the data has been copied after that month, or until the 10th.`
                  : `Next on ${dayName(page.next.day)}, about ${monthName(page.next.month)}.`
            }
          >
            <div className="stack">
              <Toggle checked={settings.auto} why={why} onChange={(auto) => set({ auto })}>
                Make the report on the 2nd of each month
              </Toggle>
              <People
                people={page.people}
                why={why}
                tell={(person, told) => send('people', { person, told }, 'Saved')}
              />
            </div>
          </Card>
        </div>
      )}
      <Card
        title="Past reports"
        about="A report never changes after it is made, unless a record in it is erased. Make another one to use newer data."
        flush
      >
        {reports.length === 0 ? (
          <Empty icon={File} title="None yet">
            {missing || !month
              ? 'Reports are listed here once there are some.'
              : 'Choose a month above and make the first one.'}
          </Empty>
        ) : (
          <Table
            label="Reports that were made"
            rows={reports.slice(turned * SIZE, (turned + 1) * SIZE)}
            rowKey={(r) => r.id}
            columns={[
              {
                title: 'Report',
                cell: (r) => (
                  <>
                    <Link href={to(`reports/${r.id}`)}>{monthName(r.month)}</Link>
                    <div className="muted small">{reportName(r.number)}</div>
                  </>
                ),
              },
              {
                title: 'Made',
                cell: (r) => (
                  <>
                    {ago(r.at)} by {r.person}
                    {r.changed && (
                      <div>
                        <Badge>A record was erased from it</Badge>
                      </div>
                    )}
                  </>
                ),
              },
              { title: 'Scored by', cell: (r) => `Version ${r.version}` },
              { title: 'Fingerprint', cell: (r) => <code>{r.fingerprint.slice(0, 12)}</code> },
              {
                title: 'What you can do',
                actions: true,
                cell: (r) => (
                  <Button small icon={Download} busy={download.busy === r.id} onClick={() => download.start(r)}>
                    Download PDF<span className="sr"> of {monthName(r.month)}</span>
                  </Button>
                ),
              },
            ]}
          />
        )}
        <Pager page={turned} size={SIZE} total={reports.length} onPage={setTurned} />
      </Card>
    </div>
  );
}

function People(props: {
  people: ReportsPage['people'];
  why: string | undefined;
  tell: (person: string, told: boolean) => void;
}) {
  const { people, why, tell } = props;
  const [words, setWords] = useState('');
  const [from, setFrom] = useState(0);
  const searched = words.trim().toLowerCase();
  const found = people.filter((p) => `${p.name} ${p.email}`.toLowerCase().includes(searched));
  return (
    <fieldset className="stack">
      <legend>Tell these people when a report is ready</legend>
      {people.length > FEW && (
        <SearchBox
          label="Search people"
          value={words}
          onChange={(typed) => {
            setWords(typed);
            setFrom(0);
          }}
        />
      )}
      {!people.some((p) => p.told) && (
        <p className="muted">Nobody is told yet. The report is still made, and is listed below.</p>
      )}
      {found.length === 0 && <p className="muted">Nobody here has this in their name or address.</p>}
      {found.slice(from * FEW, (from + 1) * FEW).map((p) => (
        <Toggle key={p.id} checked={p.told} why={why} onChange={(told) => tell(p.id, told)}>
          {p.name} <span className="muted small">{p.email}</span>
        </Toggle>
      ))}
      <Pager page={from} size={FEW} total={found.length} onPage={setFrom} />
      <p className="hint">
        They get a link that needs a sign-in, and never the file. It is under Notifications, and by email unless they
        switched off “{MAIL_GROUPS.reports}”. You can send the PDF to anybody who has no account.
      </p>
    </fieldset>
  );
}

/** Saves the PDF. Everybody who can read a report may, and it is written down. */
export function useDownload() {
  const { me } = useHere();
  const at = useAt();
  const say = useToast();
  const [busy, setBusy] = useState('');
  const start = async ({ id, month }: Pick<ReportRow, 'id' | 'month'>) => {
    setBusy(id);
    try {
      await save(`${at}/reports/download`, { id }, me.token, `churngrid-${month}-report.pdf`);
      say('The report is saved as a PDF');
    } catch (e) {
      if (!(e instanceof Refused)) throw e;
      say(e.message, 'bad');
    } finally {
      setBusy('');
    }
  };
  return { busy, start };
}
