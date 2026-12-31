'use client';
import { type Bands, can, capital, type Question } from '@churngrid/contract';
import { Badge, Button, Card, Dialog, Empty, Head, Message, Pager, Strip, Table, useToast } from '@churngrid/ui';
import { CircleCheck, Clock, Download, Inspect } from '@churngrid/ui/icons';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useAt } from '../../../../lib/add-file.tsx';
import { ask, Refused } from '../../../../lib/ask.ts';
import { saveCsv } from '../../../../lib/csv.ts';
import { Moment } from '../../../../lib/frame.tsx';
import { useOf } from '../../../../lib/goals.tsx';
import { useHere } from '../../../../lib/inside.tsx';
import { useLive } from '../../../../lib/live.ts';
import { type Band, ClientLink, Risk } from '../../../../lib/scores.tsx';
import { EVERY, number, STATUS, share } from '../../../../lib/sources.ts';
import { ago } from '../../../../lib/time.ts';

interface Problem {
  kind: string;
  title: string;
  text: string;
  weight: number;
  help: keyof typeof HELP;
  page: string;
  button: string;
  list: { column: string | null; map: number } | null;
}
interface HealthPage {
  goal: { id: string; question: Question };
  /** The version that is live, and the data map it was trained with. */
  live: { number: number; map: number } | null;
  found: {
    /** The newest data map. */
    map: number;
    problems: Problem[];
    sources: {
      id: string;
      name: string;
      status: keyof typeof STATUS;
      syncedAt: string | null;
      every: keyof typeof EVERY;
      late: boolean;
    }[];
    cells: { all: number; filled: number } | null;
    rows: { all: number; matched: number } | null;
    uncounted: string[];
    unchecked: string[];
    large: string | null;
    ideas: (keyof typeof IDEAS)[];
  } | null;
  working: boolean;
}
const HELP = {
  most: { tone: 'ok', words: 'Helps a lot' },
  some: { tone: 'info', words: 'Helps a bit' },
  little: { tone: undefined, words: 'Helps little' },
} as const;
const PAGES: Record<string, string> = { recipe: 'Open the recipe', train: 'Open Train' };
const IDEAS = {
  invoices: ['Invoices and payments', 'Paying late is often an early sign.'],
  tickets: ['Support tickets', 'They show trouble building up.'],
  usage: ['Use of your service', 'A drop often comes first.'],
  satisfaction: ['Satisfaction scores', 'What people say when they are asked.'],
  contact: ['Calls and meetings', 'They show who has not been spoken to for a long time.'],
} as const;

export function Screen() {
  const { to, organisation } = useHere();
  const { page, problem } = useLive<HealthPage>(useOf()('health'));
  const [open, setOpen] = useState<Problem>();
  if (!page) return problem ? <Message tone="bad">{problem}</Message> : <Moment />;
  const { goal, live, found } = page;
  const { noun, nouns } = goal.question;
  const builds = can(organisation.role, 'build');
  const head = (
    <>
      <Head title="Data health">
        What is missing or out of date, and which fix would help the scores most. Worked out each time this page opens.
        {!builds && ' Owners, Admins and Analysts can fix these.'}
      </Head>
      {problem && <Message tone="bad">{problem}</Message>}
    </>
  );
  if (!found)
    return (
      <>
        {head}
        <Card>
          <Empty
            icon={Inspect}
            title="Nothing to check yet"
            actions={
              builds && (
                <Link className="btn primary" href={to('map')}>
                  Open the data map
                </Link>
              )
            }
          >
            {builds ? 'Save a data map first.' : 'An Owner, Admin or Analyst has to save a data map first.'} It says
            which tables and columns this question uses.
          </Empty>
        </Card>
      </>
    );
  const { problems, sources, cells, rows, uncounted, unchecked, large, ideas } = found;
  const [first] = problems;
  const fresh = sources.filter((s) => !s.late && (s.status === 'ok' || s.status === 'syncing'));
  const unsure = page.working || uncounted.length + unchecked.length > 0;
  return (
    <>
      {head}
      <div role="status">
        {page.working && (
          <Message tone="info">Rows are being matched now. Anything it finds appears here by itself.</Message>
        )}
      </div>
      {first && first.help !== 'little' ? (
        <Message tone="warn" title={`Start with this: ${first.title}.`}>
          {live && first.weight < 1
            ? `${share(first.weight, 1)} of what moves the scores of version ${live.number} depends on it.`
            : first.text}
        </Message>
      ) : problems.some((p) => p.kind === 'stopped') ? (
        <Message tone="warn" title="A source has stopped.">
          It makes little difference to the scores now, but nothing new arrives from it.
        </Message>
      ) : (
        !unsure && (
          <Message tone="ok" title="Nothing important is wrong.">
            {problems.length > 0
              ? 'What is left below would make little difference to the scores.'
              : 'Nothing that ChurnGrid checks is missing or out of date.'}
          </Message>
        )
      )}
      {live && live.map !== found.map && (
        <Message tone="info">
          Version {live.number} was trained with version {live.map} of the data map, and the newest is {found.map}. Both
          are checked here
          {unchecked.length > 0 && `, but not how version ${live.number} matches the rows of ${unchecked.join(', ')}`}.
        </Message>
      )}
      {uncounted.length > 0 && (
        <Message tone="info">
          The rows of {uncounted.join(', ')} have not been matched, so they are not checked here. Open the data map to
          try again.
        </Message>
      )}
      {large && (
        <Message tone="info">
          {large} is too large to look at each row here, so gaps are counted in rows, and repeated {nouns} are not
          looked for.
        </Message>
      )}
      <Strip
        items={[
          { value: `${fresh.length} of ${sources.length}`, name: 'sources up to date' },
          ...(cells ? [{ value: share(cells.filled, cells.all), name: 'of cells filled in' }] : []),
          ...(rows ? [{ value: share(rows.matched, rows.all), name: `of rows find their ${noun}` }] : []),
          { value: number(problems.length), name: problems.length === 1 ? 'thing to fix' : 'things to fix' },
        ]}
      />
      <Card
        title="What to fix, best first"
        about={
          live === null
            ? 'Ordered by how many facts depend on it. Once a version is live, the order goes by what that version relies on.'
            : `Ordered by how much version ${live.number} relies on it, and how many ${nouns} are affected.`
        }
        flush={problems.length > 0}
      >
        {problems.length === 0 ? (
          <Empty icon={CircleCheck} title={unsure ? 'Nothing found so far' : 'All clear'}>
            {unsure ? 'Some rows have not been checked yet.' : 'There is nothing to fix.'}
          </Empty>
        ) : (
          <Table
            label="What to fix"
            rows={problems}
            rowKey={(p) => p.title}
            columns={[
              {
                title: 'Problem',
                wide: true,
                cell: (p) => (
                  <>
                    <strong className="wrap">{p.title}</strong>
                    <div className="muted small wrap">{p.text}</div>
                  </>
                ),
              },
              {
                title: live === null ? 'Share of facts' : 'Weight in scores',
                number: true,
                // An ID, or the outcome itself, is not one fact among others
                cell: (p) => (p.weight === 1 ? 'All' : share(p.weight, 1)),
              },
              {
                title: 'Fixing it',
                cell: ({ help }) => {
                  const { tone, words } = HELP[help];
                  return <Badge {...(tone ? { tone } : {})}>{words}</Badge>;
                },
              },
              {
                title: 'Next step',
                cell: (p) =>
                  p.list ? (
                    <Button small onClick={() => setOpen(p)}>
                      {p.button}
                      <span className="sr">{p.title}</span>
                    </Button>
                  ) : (
                    <Link className="btn sm" href={to(p.page)}>
                      {p.button}
                      <span className="sr">{p.title}</span>
                    </Link>
                  ),
              },
            ]}
          />
        )}
      </Card>
      <div className="cols">
        <Card title="Each source" about="The ones this question uses." flush>
          <Table
            label="Sources"
            dense
            rows={sources}
            rowKey={(s) => s.id}
            columns={[
              {
                title: 'Source',
                cell: (s) => (
                  <Link className="wrap" href={to(`sources/${s.id}`)}>
                    {s.name}
                  </Link>
                ),
              },
              { title: 'Last good copy', cell: (s) => (s.syncedAt ? ago(s.syncedAt) : 'None yet') },
              { title: 'Schedule', cell: (s) => EVERY[s.every] },
              {
                title: 'Status',
                cell: (s) => {
                  const { tone, icon, words } =
                    s.late && s.status === 'ok'
                      ? ({ tone: 'warn', icon: Clock, words: 'Late' } as const)
                      : STATUS[s.status];
                  return (
                    <Badge tone={tone} icon={icon}>
                      {words}
                    </Badge>
                  );
                },
              },
            ]}
          />
        </Card>
        <Card
          title="Data this question does not use yet"
          about="Kinds that often help. ChurnGrid can say how much only after a version has learned from them."
          flush={ideas.length > 0}
          actions={ideas.length > 0 && <Link href={to('sources')}>Your sources</Link>}
        >
          {ideas.length === 0 ? (
            <Empty icon={CircleCheck} title="It uses the usual kinds">
              Invoices, tickets, use, satisfaction and calls all seem to be here.
            </Empty>
          ) : (
            <ul className="list">
              {ideas.map((idea) => (
                <li key={idea}>
                  <div className="grow">
                    <strong>{IDEAS[idea][0]}</strong>
                    <div className="muted small">{IDEAS[idea][1]}</div>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
      <Concerned goal={goal} problem={open} to={to} onClose={() => setOpen(undefined)} />
    </>
  );
}

interface ConcernedPage {
  rows: { id: string; name: string; owner: string | null; risk: { chance: number; band: Band } | null }[];
  bands: Bands | null;
  found: number;
  size: number;
}
/** Everybody that one problem is about, for whoever fills in the gaps. */
function Concerned(props: {
  goal: HealthPage['goal'];
  problem: Problem | undefined;
  to: (path: string) => string;
  onClose: () => void;
}) {
  const { me } = useHere();
  const at = useAt();
  const say = useToast();
  const { goal, problem, to, onClose } = props;
  const { noun, nouns } = goal.question;
  const [turned, setTurned] = useState({ list: '', page: 0 });
  const [found, setFound] = useState<ConcernedPage>();
  const [fault, setFault] = useState('');
  const [busy, setBusy] = useState(false);
  const { column = null, map = 0 } = problem?.list ?? {};
  const which = { goal: goal.id, map, ...(column === null ? {} : { column }) };
  const list = problem ? `${new URLSearchParams({ ...which, map: String(map) })}` : '';
  const page = turned.list === list ? turned.page : 0;
  useEffect(() => {
    setFault('');
    if (!list) {
      setFound(undefined);
      setTurned({ list: '', page: 0 });
      return;
    }
    let here = true;
    ask<ConcernedPage>(`${at}/health/list?${list}&page=${page}`).then(
      (got) => here && setFound(got),
      (e: Refused) => {
        if (!here) return;
        setFault(e.message);
        setFound(undefined);
      },
    );
    return () => {
      here = false;
    };
  }, [at, list, page]);
  const download = async () => {
    setBusy(true);
    try {
      const { csv, rows, all } = await ask<{ csv: string; rows: number; all: number }>(
        `${at}/health/copy`,
        which,
        me.token,
      );
      saveCsv(csv, 'churngrid-to-fix.csv');
      const first = rows < all ? `The first ${number(rows)} of ${number(all)} are downloaded` : 'Downloaded';
      say(`${first}. The audit trail says so too`);
    } catch (e) {
      if (!(e instanceof Refused)) throw e;
      say(e.message, 'bad');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open={problem !== undefined}
      onClose={onClose}
      title={problem?.title ?? ''}
      about={`${problem?.text ?? ''}${found?.bands ? ' Highest chance first.' : ''}`}
      wide
      footer={
        <>
          <Button icon={Download} busy={busy} disabled={!found} onClick={download}>
            Download as CSV
          </Button>
          {problem && (
            <Link className="btn primary" href={to(problem.page)}>
              {PAGES[problem.page] ?? 'Open the source'}
            </Link>
          )}
        </>
      }
    >
      {fault && <Message tone="bad">{fault}</Message>}
      {!found && !fault && <Moment />}
      {found && (
        <>
          <Table
            label={capital(nouns)}
            dense
            rows={found.rows}
            rowKey={(r) => r.id}
            columns={[
              {
                title: capital(noun),
                cell: (r) => (
                  <>
                    {r.risk ? <ClientLink id={r.id}>{r.name}</ClientLink> : r.name}
                    {r.name !== r.id && <span className="muted small"> {r.id}</span>}
                  </>
                ),
              },
              ...(found.bands
                ? [
                    {
                      title: 'Chance',
                      cell: ({ risk }: ConcernedPage['rows'][number]) =>
                        risk && found.bands ? (
                          <Risk {...risk} bands={found.bands} />
                        ) : (
                          <span className="muted">Not scored</span>
                        ),
                    },
                  ]
                : []),
              ...(found.rows.some((r) => r.owner)
                ? [
                    {
                      title: 'Account manager',
                      cell: (r: ConcernedPage['rows'][number]) =>
                        r.owner ?? <span className="muted">No account manager</span>,
                    },
                  ]
                : []),
            ]}
          />
          <Pager page={page} size={found.size} total={found.found} onPage={(to) => setTurned({ list, page: to })} />
        </>
      )}
    </Dialog>
  );
}
