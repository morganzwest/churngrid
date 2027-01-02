'use client';
import { aOf, can, capital, whoCan } from '@churngrid/contract';
import { Badge, Button, Card, Dialog, LinkButton, Message, Progress, Table, useToast } from '@churngrid/ui';
import { Download, FileUp, Trash } from '@churngrid/ui/icons';
import { useEffect, useRef, useState } from 'react';
import { FileSteps, useAt, useFile } from './add-file.tsx';
import { ask, Refused, save } from './ask.ts';
import { Moment } from './frame.tsx';
import { useOf } from './goals.tsx';
import { useHere } from './here.tsx';
import { useLive } from './live.ts';
import { useQuestion } from './question.tsx';
import { type Band, mainReasons, type Reason, Risk, type RunsPage, Untested } from './scores.tsx';
import { many, number } from './sources.ts';
import { day, moment } from './time.ts';

/** Records that were scored together and are kept for a week. Times arrive as text. */
interface Scored {
  id: string;
  at: string;
  person: string;
  /** Null for what another system sent. */
  name: string | null;
  status: 'waiting' | 'running' | 'done' | 'failed';
  progress: number;
  records: number | null;
  problem: string | null;
  until: string;
}
interface ScoredPage extends Scored {
  result: null | {
    version: number;
    tested: boolean;
    high: number;
    medium: number;
    scored: number;
    risky: number;
    riskiest: { row: number; id: string; name: string | null; chance: number; band: Band; reasons: Reason[] }[];
    wrong: { row: number; id: string | null; problems: { field: string | null; message: string }[] }[];
    sheet: string | null;
    /** Tables that no file of one table can hold. */
    others: string[];
    missing: string[];
    unused: string[];
    assumed: string[];
    skipped: number;
    skipped_rows: number[];
  };
}
type Goal = RunsPage['goal'];
/** What the main table and its IDs are called, once a version is live. */
type Main = null | { table: string; id: string };
const nameOf = (s: Pick<Scored, 'name'>) => s.name ?? 'Sent by another system';
/** The first few, and how many more there are. */
const some = (names: string[]) =>
  names
    .slice(0, 5)
    .map((n) => `“${n}”`)
    .join(', ') + (names.length > 5 ? ` and ${number(names.length - 5)} more` : '');

/** The button, and those of the last week with what came of each (FR-91). */
export function useScoredFiles(goal: Goal | undefined, live: number | null) {
  const { organisation } = useHere();
  const list = useLive<{ files: Scored[]; main: Main }>(useOf()('score/files'));
  /** Which one is open, or `new` for the next. */
  const [open, setOpen] = useState('');
  const files = list.page?.files ?? [];
  const why = !can(organisation.role, 'build')
    ? whoCan('build')
    : live === null
      ? 'Put a version live first.'
      : undefined;
  const button = (
    <Button icon={FileUp} why={why} onClick={() => setOpen('new')}>
      Score a file
    </Button>
  );
  const card = (
    <>
      {list.problem && <Message tone="bad">{list.problem}</Message>}
      {files.length > 0 && (
        <Card
          title="Scored from a file or by another system"
          about="Records that are in no source. Each file or batch is deleted after 7 days."
          flush
        >
          <Table
            label="Files and batches"
            rows={files}
            rowKey={(f) => f.id}
            onRow={(f) => setOpen(f.id)}
            columns={[
              {
                title: 'File',
                wide: true,
                cell: (f) => (
                  <LinkButton onClick={() => setOpen(f.id)}>
                    {nameOf(f)}
                    {f.name === null && <span className="sr">, {moment(f.at)}</span>}
                  </LinkButton>
                ),
              },
              { title: 'When', cell: (f) => moment(f.at) },
              { title: 'Sent by', cell: (f) => f.person },
              { title: 'Rows', number: true, cell: (f) => (f.records === null ? '' : number(f.records)) },
              { title: 'Status', cell: (f) => <State {...f} /> },
            ]}
          />
        </Card>
      )}
      {goal && (
        <ScoreFile
          open={open}
          goal={goal}
          main={list.page?.main ?? null}
          onOpen={(id) => {
            setOpen(id);
            list.read();
          }}
          onClose={() => {
            setOpen('');
            // The one that was open may be gone from the list, and the focus with it
            list.read();
          }}
        />
      )}
    </>
  );
  return { button, card };
}
function State({ status, progress }: Pick<Scored, 'status' | 'progress'>) {
  if (status === 'done') return <Badge tone="ok">Scored</Badge>;
  if (status === 'failed') return <Badge tone="bad">Not scored</Badge>;
  return <Badge tone="info">{status === 'waiting' ? 'Waiting' : `${progress}%`}</Badge>;
}

function ScoreFile(props: { open: string; goal: Goal; main: Main; onOpen: (id: string) => void; onClose: () => void }) {
  const { open, goal, main, onOpen, onClose } = props;
  const { me } = useHere();
  const at = useAt();
  const file = useFile();
  const [problem, setProblem] = useState('');
  const ready = file.upload?.status === 'ready' ? file.upload.id : '';
  const begun = useRef('');
  // Nothing is asked before it is scored. What was made of it is said with the scores
  useEffect(() => {
    if (!ready || begun.current === ready) return;
    begun.current = ready;
    ask<{ id: string }>(`${at}/score/files`, { goal: goal.id, upload: ready }, me.token).then(
      ({ id }) => {
        file.drop(true);
        onOpen(id);
      },
      (e: Refused) => {
        file.drop();
        setProblem(e.problem.errors?.[0]?.message ?? e.message);
      },
    );
  }, [ready, at, goal.id, me.token, file.drop, onOpen]);
  const close = () => {
    file.drop();
    setProblem('');
    onClose();
  };
  const give = (chosen: File) => {
    setProblem('');
    return file.give(chosen);
  };
  if (open !== 'new' && open !== '')
    return <OneFile key={open} id={open} goal={goal} onAnother={() => onOpen('new')} onClose={close} />;
  return (
    <Dialog
      open={open === 'new'}
      onClose={close}
      unsaved={file.held}
      wide
      title="Score a file"
      about={`For records that are not in any source yet. Each row is scored, and none is kept as ${aOf(goal.question.noun)}.`}
      footer={<Button onClick={close}>Close</Button>}
    >
      <div className="stack">
        {problem && (
          <Message tone="bad" title="This file was not scored.">
            {problem}
          </Message>
        )}
        {ready ? (
          <Moment />
        ) : (
          <FileSteps
            file={{ ...file, give }}
            about={`XLSX, CSV, TSV, Parquet or JSON Lines, up to 100,000 rows.${main ? ` Use the column names of “${main.table}”, with “${main.id}” in every row.` : ''} The rows and their scores are deleted after 7 days.`}
          />
        )}
      </div>
    </Dialog>
  );
}

function OneFile(props: { id: string; goal: Goal; onAnother: () => void; onClose: () => void }) {
  const { id, goal, onAnother, onClose } = props;
  const { me, organisation } = useHere();
  const at = useAt();
  const say = useToast();
  const { page, problem, busy, doing } = useLive<ScoredPage>(`${at}/score/files/one?file=${id}`);
  const result = page?.result;
  const working = page?.status === 'waiting' || page?.status === 'running';
  const why = can(organisation.role, 'build') ? undefined : whoCan('build');
  const { consider, dialog } = useQuestion();
  const act = (what: string, work: () => Promise<unknown>, after?: () => void) =>
    doing(what, () =>
      work().then(after, (e) => {
        if (!(e instanceof Refused)) throw e;
        say(e.message, 'bad');
      }),
    );
  const remove = () =>
    page &&
    consider({
      title: `${working ? 'Stop and delete' : 'Delete'} “${nameOf(page)}”?`,
      about: 'The rows and their scores are deleted for everyone in this workspace. What the audit trail says stays.',
      yes: working ? 'Stop and delete' : 'Delete',
      danger: true,
      work: async () => {
        await ask(`${at}/score/files/remove`, { file: id }, me.token);
        say('Deleted');
        onClose();
      },
    });
  const download = () =>
    act(
      'copy',
      () => save(`${at}/score/files/copy`, { file: id }, me.token, `churngrid-scored-${page?.at.slice(0, 10)}.csv`),
      () => say('Downloaded. The audit trail says so too'),
    );
  const shown = (
    <Dialog
      open
      onClose={onClose}
      wide
      title={page ? nameOf(page) : problem ? 'Not found' : 'One moment'}
      about={page && `Sent by ${page.person}, ${moment(page.at)}. Deleted on ${day(page.until.slice(0, 10))}.`}
      footer={
        <>
          {result && (
            <Button icon={Download} busy={busy === 'copy'} onClick={download}>
              Download as CSV
            </Button>
          )}
          {page && !working && (
            <Button icon={Trash} why={why} onClick={remove}>
              Delete
            </Button>
          )}
          {page && !working && (
            <Button icon={FileUp} why={why} onClick={onAnother}>
              Another file
            </Button>
          )}
          <Button onClick={onClose}>Close</Button>
        </>
      }
    >
      <div className="stack">
        {problem && <Message tone="bad">{problem}</Message>}
        {!page && !problem && <Moment />}
        <div role="status" className="stack">
          {page && working && (
            <Message
              tone="info"
              title={page.status === 'waiting' ? 'Waiting for its turn.' : 'Scoring the rows.'}
              below={<Progress percent={page.progress} label={`Scoring ${nameOf(page)}`} />}
              actions={
                <Button small why={why} onClick={remove}>
                  Stop and delete
                </Button>
              }
            >
              This window can be closed. The scores will be on this page.
            </Message>
          )}
          {result && page && <Summary page={page} result={result} />}
          {result && result.scored > 0 && <Untested by={[result]} question={goal.question} />}
        </div>
        {page?.problem && (
          <Message tone="bad" title="Nothing was scored.">
            {page.problem}
          </Message>
        )}
        {result && result.riskiest.length > 0 && <h3>Most at risk</h3>}
        {result && result.riskiest.length > 0 && (
          <Table
            label="Most at risk"
            dense
            rows={result.riskiest}
            rowKey={(r) => String(r.row)}
            columns={[
              { title: capital(goal.question.noun), cell: (r) => r.name ?? r.id },
              { title: 'Chance', cell: (r) => <Risk {...r} bands={result} /> },
              {
                title: 'Main reasons',
                wide: true,
                cell: (r) => <span className="small">{mainReasons(r.reasons)}</span>,
              },
            ]}
          />
        )}
        {result && result.scored > result.riskiest.length && (
          <p className="muted small">
            The {number(result.riskiest.length)} most at risk. Download the CSV for all {number(result.scored)}.
          </p>
        )}
        {result && result.wrong.length > 0 && page && (
          <>
            <h3>Not scored</h3>
            <Table
              label="Not scored"
              dense
              rows={result.wrong}
              rowKey={(r) => String(r.row)}
              columns={[
                { title: page.name === null ? 'Line' : 'Row', cell: (r) => number(r.row) },
                { title: 'ID', cell: (r) => r.id ?? 'None' },
                {
                  title: 'What to put right',
                  wide: true,
                  cell: (r) => r.problems.map((p) => (p.field ? `${p.field}: ${p.message}` : p.message)).join(' '),
                },
              ]}
            />
            {(page.records ?? 0) - result.scored > result.wrong.length && (
              <p className="muted small">
                The first {number(result.wrong.length)}. The CSV has all {number((page.records ?? 0) - result.scored)}.
              </p>
            )}
          </>
        )}
      </div>
    </Dialog>
  );
  return (
    <>
      {shown}
      {dialog}
    </>
  );
}

function Summary({ page, result }: { page: Scored; result: NonNullable<ScoredPage['result']> }) {
  const { scored, risky, version, sheet, others, missing, unused, assumed, skipped, skipped_rows: rows } = result;
  const all = page.records ?? 0;
  if (scored === 0)
    return (
      <Message
        tone="bad"
        title={all === 1 ? 'The only row could not be scored.' : `None of the ${number(all)} rows could be scored.`}
      >
        Put right what is listed and send {page.name === null ? 'them' : 'the file'} again.
      </Message>
    );
  const notes = [
    sheet !== null && `Only the sheet “${sheet}” was scored.`,
    others.length > 0 && `A file has the columns of your main table only, so facts from ${some(others)} are unknown.`,
    missing.length > 0 &&
      `The file has no ${some(missing)}, so the model treats ${missing.length === 1 ? 'it' : 'them'} as unknown.`,
    unused.length > 0 &&
      `${some(unused)} ${unused.length === 1 ? 'is' : 'are'} not in your main table and ${unused.length === 1 ? 'was' : 'were'} not used.`,
    assumed.length > 0 &&
      `The dates in ${some(assumed)} could be day first or month first. They were read day first, so 03/04/2026 is 3 April. If that is wrong, write them as 2026-04-03 and score the file again.`,
    skipped > 0 &&
      `${many(skipped, 'row')} with more values than there are headings ${skipped === 1 ? 'was' : 'were'} left out (${rows.slice(0, 5).map(number).join(', ')}${skipped > 5 ? ' and more' : ''}).`,
  ].filter((n) => n !== false);
  return (
    <>
      <p>
        <strong>{scored === all ? many(scored, 'row') : `${number(scored)} of ${many(all, 'row')}`} scored</strong> with
        version {version}, {risky === 0 ? 'none' : number(risky)} at high risk.
      </p>
      {notes.length > 0 && (
        <Message tone={missing.length + assumed.length + others.length + skipped > 0 ? 'warn' : 'info'}>
          {notes.join(' ')}
        </Message>
      )}
    </>
  );
}
