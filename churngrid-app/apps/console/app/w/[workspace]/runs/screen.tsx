'use client';
import { capital, pounds, type Question } from '@churngrid/contract';
import {
  Button,
  Card,
  Dialog,
  Empty,
  Head,
  KeyValues,
  LinkButton,
  Message,
  Pager,
  Table,
  useToast,
} from '@churngrid/ui';
import { Download, History } from '@churngrid/ui/icons';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useAt } from '../../../../lib/add-file.tsx';
import { ask, Refused } from '../../../../lib/ask.ts';
import { saveCsv } from '../../../../lib/csv.ts';
import { Moment } from '../../../../lib/frame.tsx';
import { useOf } from '../../../../lib/goals.tsx';
import { useHere } from '../../../../lib/inside.tsx';
import { useLive } from '../../../../lib/live.ts';
import { useScoredFiles } from '../../../../lib/score-file.tsx';
import {
  ClientLink,
  mainReasons,
  Risk,
  type RunRow,
  type RunsPage,
  ScoreEveryone,
  type ScoreRow,
  ScoringNow,
  Untested,
} from '../../../../lib/scores.tsx';
import { number } from '../../../../lib/sources.ts';
import { day, moment } from '../../../../lib/time.ts';

export function Screen() {
  const { to } = useHere();
  const [at, setAt] = useState(0);
  const { page, problem, busy, doing } = useLive<RunsPage>(useOf()('runs', { page: String(at) }));
  const [open, setOpen] = useState<RunRow>();
  const files = useScoredFiles(page?.goal, page?.live ?? null);
  if (!page) return problem ? <Message tone="bad">{problem}</Message> : <Moment />;
  const { runs, goal, live } = page;
  const { nouns } = goal.question;
  return (
    <>
      <Head
        title="Scoring runs"
        actions={
          <>
            {files.button}
            <ScoreEveryone {...{ page, busy, doing }} primary />
          </>
        }
      >
        Every time all {nouns} were scored: after each sync, when a version goes live, and at least once a day.
      </Head>
      {problem && <Message tone="bad">{problem}</Message>}
      <ScoringNow {...{ page, doing }} />
      <Card flush={runs.length > 0}>
        {runs.length === 0 ? (
          <Empty
            icon={History}
            title="No runs yet"
            {...(live === null
              ? {
                  actions: (
                    <Link className="btn" href={to('versions')}>
                      See the versions
                    </Link>
                  ),
                }
              : {})}
          >
            {live === null ? 'Put a version live, and everyone is scored with it.' : 'The first one is listed here.'}
          </Empty>
        ) : (
          <>
            <Table
              label="Scoring runs"
              rows={runs}
              rowKey={(r) => r.id}
              onRow={setOpen}
              columns={[
                { title: 'When', cell: (r) => <LinkButton onClick={() => setOpen(r)}>{moment(r.at)}</LinkButton> },
                { title: 'Started by', cell: (r) => startedBy(r) },
                { title: 'Version', cell: (r) => r.version },
                { title: 'Data copied on', cell: (r) => day(r.copied) },
                { title: 'Scored', number: true, cell: (r) => number(r.records) },
                { title: 'High risk', number: true, cell: (r) => number(r.high) },
              ]}
            />
            <Pager page={at} size={page.size} total={page.found} onPage={setAt} />
          </>
        )}
      </Card>
      {files.card}
      <OneRun run={open} question={goal.question} onClose={() => setOpen(undefined)} />
    </>
  );
}
const startedBy = (r: RunRow) => (r.why === 'By hand' ? r.person : r.why);

function OneRun({ run, question, onClose }: { run: RunRow | undefined; question: Question; onClose: () => void }) {
  const { me, to } = useHere();
  const at = useAt();
  const say = useToast();
  const [first, setFirst] = useState<ScoreRow[]>();
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const id = run?.id;
  useEffect(() => {
    setFirst(undefined);
    setProblem('');
    if (!id) return;
    let here = true;
    ask<{ first: ScoreRow[] }>(`${at}/runs/one?run=${id}`).then(
      (found) => here && setFirst(found.first),
      (e: Refused) => here && setProblem(e.message),
    );
    return () => {
      here = false;
    };
  }, [at, id]);
  const download = async () => {
    setBusy(true);
    try {
      const { csv, rows, all } = await ask<{ csv: string; rows: number; all: number }>(
        `${at}/runs/copy`,
        { run: id },
        me.token,
      );
      saveCsv(csv, `churngrid-scores-${run?.day}.csv`);
      say(
        rows < all
          ? `Downloaded the first ${number(rows)} of ${number(all)}. The audit trail says so too`
          : 'Downloaded. The audit trail says so too',
      );
    } catch (e) {
      if (!(e instanceof Refused)) throw e;
      say(e.message, 'bad');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open={run !== undefined}
      onClose={onClose}
      title={run ? moment(run.at) : ''}
      about={run && `Started by: ${startedBy(run)}`}
      footer={
        <>
          {run && (
            <Link className="btn" href={to(`history?run=${run.id}`)}>
              Where they came from
            </Link>
          )}
          <Button icon={Download} busy={busy} onClick={download}>
            Download as CSV
          </Button>
          <Button onClick={onClose}>Close</Button>
        </>
      }
    >
      {run && (
        <div className="stack">
          <Untested by={[run]} question={question} />
          <KeyValues
            items={[
              ['Version', String(run.version)],
              ['Worked out as of', day(run.day)],
              ['Data copied on', day(run.copied)],
              ['Scored', number(run.records)],
              ['High risk', number(run.high)],
              ['Medium risk', number(run.medium)],
              ['Value at risk', run.value === null ? 'Not known' : pounds(run.value)],
              ['ID for other systems', <code key="id">{run.id}</code>],
            ]}
          />
          {problem && <Message tone="bad">{problem}</Message>}
          {!first && !problem && <Moment />}
          {first && first.length > 0 && (
            <>
              <h3>Most at risk in this run</h3>
              <Table
                label="Most at risk in this run"
                dense
                rows={first}
                rowKey={(c) => c.id}
                columns={[
                  {
                    title: capital(question.noun),
                    cell: (c) => <ClientLink id={c.id}>{c.name}</ClientLink>,
                  },
                  { title: 'Chance', cell: (c) => <Risk chance={c.chance} band={c.band} bands={run.bands} /> },
                  {
                    title: 'Main reasons',
                    wide: true,
                    cell: (c) => <span className="small">{mainReasons(c.reasons)}</span>,
                  },
                  {
                    title: 'Value at risk',
                    number: true,
                    cell: (c) => (c.value === null ? 'Not known' : pounds(c.value)),
                  },
                ]}
              />
            </>
          )}
        </div>
      )}
    </Dialog>
  );
}
