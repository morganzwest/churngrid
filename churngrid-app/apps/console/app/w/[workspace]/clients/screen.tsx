'use client';
import { capital, pounds, short } from '@churngrid/contract';
import {
  Button,
  Card,
  Checkbox,
  Dropdown,
  Empty,
  Field,
  Filters,
  Head,
  Message,
  Pager,
  SearchBox,
  Strip,
  Table,
} from '@churngrid/ui';
import { Search, Tasks, Users } from '@churngrid/ui/icons';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useRef, useState } from 'react';
import { NewAction, useWhyNot, type Whom } from '../../../../lib/actions.tsx';
import { Moment } from '../../../../lib/frame.tsx';
import { useOf } from '../../../../lib/goals.tsx';
import { useHere } from '../../../../lib/inside.tsx';
import { useLive } from '../../../../lib/live.ts';
import {
  Change,
  ClientLink,
  type ClientsPage,
  listed,
  mainReasons,
  NobodyActive,
  Risk,
  ScoringNow,
} from '../../../../lib/scores.tsx';
import { many, number } from '../../../../lib/sources.ts';
import { ago, day } from '../../../../lib/time.ts';

const ANY = { search: '', band: '', owner: '', unowned: '', sort: 'rank', down: '', page: '0' };
type Wanted = typeof ANY;
/** Not a name that anybody has. */
const NO_OWNER = ' ';
const queryOf = (wanted: Wanted) =>
  new URLSearchParams(Object.entries(wanted).filter(([name, value]) => value !== ANY[name as keyof Wanted])).toString();

/** What is wanted is in the address, so that it is still there when somebody comes back from a client. */
export function Screen() {
  return (
    <Suspense fallback={<Moment />}>
      <Clients />
    </Suspense>
  );
}

function Clients() {
  const { to, goal: open } = useHere();
  const router = useRouter();
  const whyNot = useWhyNot();
  // Kept while somebody looks through the pages
  const [picked, setPicked] = useState<Whom>([]);
  const [planning, setPlanning] = useState(false);
  const given = useSearchParams();
  const wanted = Object.fromEntries(
    Object.entries(ANY).map(([name, value]) => [name, given.get(name) ?? value]),
  ) as Wanted;
  const query = queryOf(wanted);
  const choose = (change: Partial<Wanted>) => {
    const next = queryOf({ ...wanted, page: '0', ...change });
    history.replaceState(null, '', next ? `?${next}` : location.pathname);
  };
  const [typed, setTyped] = useState(wanted.search);
  const latest = useRef({ choose, searched: wanted.search });
  latest.current = { choose, searched: wanted.search };
  useEffect(() => {
    Object.assign(listed, { goal: open.id, query: query && `?${query}` });
  }, [open.id, query]);
  // The address can change without any typing, such as when somebody goes back
  useEffect(() => setTyped((now) => (now.trim() === wanted.search.trim() ? now : wanted.search)), [wanted.search]);
  // Waits until the typing stops
  useEffect(() => {
    const soon = setTimeout(() => typed !== latest.current.searched && latest.current.choose({ search: typed }), 250);
    return () => clearTimeout(soon);
  }, [typed]);
  const { page, problem, doing } = useLive<ClientsPage>(`${useOf()('clients')}&${query}`);
  if (!page) return problem ? <Message tone="bad">{problem}</Message> : <Moment />;
  const { run, goal, rows } = page;
  const { noun, nouns } = goal.question;
  if (!run)
    return (
      <>
        <Head title={capital(nouns)} />
        <ScoringNow {...{ page, doing }} />
        <Card>
          {page.working ? (
            <Empty icon={Users} title="The first scores are being made">
              Every active {noun} is listed here as soon as they are done.
            </Empty>
          ) : (
            <Empty
              icon={Users}
              title="No scores yet"
              actions={
                <Link className="btn primary" href={to('overview')}>
                  See what is next
                </Link>
              }
            >
              Every active {noun} is listed here once a version is live and everyone has been scored.
            </Empty>
          )}
        </Card>
      </>
    );
  const clear = () => {
    setTyped('');
    choose({ ...ANY, sort: wanted.sort, down: wanted.down });
  };
  // By rank is by value at risk, or by chance where no amounts are known
  const byRank = run.value === null ? 'chance' : 'value';
  const sorting =
    wanted.sort === 'rank' ? { by: byRank, down: true } : { by: wanted.sort, down: wanted.down === 'true' };
  const sort = (by: string, down: boolean) =>
    choose(by === byRank && down ? { sort: 'rank', down: '' } : { sort: by, down: String(down) });
  return (
    <>
      <Head title={capital(nouns)}>
        {run.value === null ? 'Ranked by chance, because no amounts are known' : 'Ranked by value at risk'}. The chance
        is to {goal.question.will} within {run.horizon} days, and beside each main reason is how many points it added.
        Scored {ago(run.at)}.{' '}
        {page.before
          ? `The change is since ${day(page.before)}.`
          : `Changes show from the second day that version ${run.version} scores.`}
      </Head>
      {problem && <Message tone="bad">{problem}</Message>}
      <ScoringNow {...{ page, doing }} />
      {run.records === 0 ? (
        <NobodyActive page={page} />
      ) : (
        <>
          <Strip
            items={[
              { name: 'at high risk', value: number(run.high) },
              ...(run.value === null ? [] : [{ name: 'at risk', value: short(run.value) }]),
              { name: 'scored', value: number(run.records) },
            ]}
          />
          <Card flush>
            <Filters
              onClear={clear}
              filters={[
                {
                  label: 'Risk',
                  value: wanted.band,
                  onChange: (band) => choose({ band }),
                  options: [
                    { value: '', label: 'Any risk' },
                    { value: 'high', label: 'High risk' },
                    { value: 'medium', label: 'Medium risk' },
                    { value: 'low', label: 'Low risk' },
                  ],
                },
                ...(page.owners.length > 0
                  ? [
                      {
                        label: 'Account manager',
                        value: wanted.unowned ? NO_OWNER : wanted.owner,
                        onChange: (owner: string) =>
                          choose(owner === NO_OWNER ? { owner: '', unowned: 'true' } : { owner, unowned: '' }),
                        options: [
                          { value: '', label: 'Any account manager' },
                          ...(page.unowned ? [{ value: NO_OWNER, label: 'No account manager' }] : []),
                          ...page.owners.map((owner) => ({ value: owner, label: owner })),
                        ],
                      },
                    ]
                  : []),
              ]}
            >
              <SearchBox label={`Search ${nouns}`} value={typed} onChange={setTyped} />
              <div className="card-sort">
                <Field label="Sort by">
                  <Dropdown
                    value={`${sorting.by} ${sorting.down}`}
                    onChange={(to) => {
                      const [by = byRank, down] = to.split(' ');
                      sort(by, down === 'true');
                    }}
                    options={ORDERS.filter((o) => run.value !== null || !/^(value|money)/.test(o.value))}
                  />
                </Field>
              </div>
            </Filters>
            <p className="sr" role="status">
              {many(page.found, noun, nouns)} found
            </p>
            {rows.length === 0 ? (
              <Empty icon={Search} title="No matches" actions={<Button onClick={clear}>Clear filters</Button>}>
                Try fewer filters. Only {nouns} that are active now are scored.
              </Empty>
            ) : (
              <>
                <Table
                  label={capital(nouns)}
                  rows={rows}
                  rowKey={(c) => c.id}
                  sorting={{
                    ...sorting,
                    // Names are looked at from A, and everything else from the top down
                    onSort: (by) => sort(by, sorting.by === by ? !sorting.down : by !== 'name'),
                  }}
                  columns={[
                    {
                      title: capital(noun),
                      sort: 'name',
                      cell: (c) =>
                        whyNot ? (
                          <ClientLink id={c.id}>{c.name}</ClientLink>
                        ) : (
                          <span className="row tight">
                            <Checkbox
                              hideLabel
                              checked={picked.some((p) => p.id === c.id)}
                              onChange={(on) =>
                                setPicked([
                                  ...picked.filter((p) => p.id !== c.id),
                                  ...(on ? [{ id: c.id, name: c.name }] : []),
                                ])
                              }
                            >
                              Select {c.name}
                            </Checkbox>
                            <ClientLink id={c.id}>{c.name}</ClientLink>
                          </span>
                        ),
                    },
                    {
                      title: 'Chance',
                      sort: 'chance',
                      cell: (c) => <Risk chance={c.chance} band={c.band} bands={page.bands} />,
                    },
                    {
                      title: 'Main reasons',
                      wide: true,
                      cell: (c) => <span className="small">{mainReasons(c.reasons)}</span>,
                    },
                    {
                      title: 'Change',
                      number: true,
                      sort: 'change',
                      cell: (c) => <Change by={c.change} before={page.before} />,
                    },
                    {
                      title: 'Amount a month',
                      number: true,
                      sort: 'money',
                      cell: (c) => (c.money === null ? <span className="muted">Not known</span> : pounds(c.money)),
                    },
                    {
                      title: 'Value at risk',
                      number: true,
                      sort: 'value',
                      cell: (c) => (c.value === null ? <span className="muted">Not known</span> : pounds(c.value)),
                    },
                    ...(page.owners.length > 0
                      ? [
                          {
                            title: 'Account manager',
                            cell: (c: ClientsPage['rows'][number]) =>
                              c.owner ?? <span className="muted">No account manager</span>,
                          },
                        ]
                      : []),
                  ]}
                />
                <Pager
                  page={Number(wanted.page)}
                  size={page.size}
                  total={page.found}
                  onPage={(to) => choose({ page: String(to) })}
                />
              </>
            )}
          </Card>
        </>
      )}
      {picked.length > 0 && (
        <div className="wizfoot">
          <span role="status">{many(picked.length, noun, nouns)} selected</span>
          <span className="row tight">
            <Button
              onClick={() => {
                setPicked([]);
              }}
            >
              Clear the selection
            </Button>
            <Button
              kind="primary"
              icon={Tasks}
              why={picked.length > MOST ? `At most ${MOST} at once.` : undefined}
              onClick={() => setPlanning(true)}
            >
              Create {many(picked.length, 'action')}
            </Button>
          </span>
        </div>
      )}
      {planning && (
        <NewAction
          whom={picked}
          managers={page.owners.length > 0}
          onClose={() => setPlanning(false)}
          onDone={() => router.push(to('actions'))}
        />
      )}
    </>
  );
}
/** As many as the API takes in one go. */
const MOST = 200;
const ORDERS = [
  { value: 'value true', label: 'Most at risk first' },
  { value: 'chance true', label: 'Highest chance first' },
  { value: 'change true', label: 'Risen most first' },
  { value: 'money true', label: 'Largest amount first' },
  { value: 'name false', label: 'Name, A to Z' },
];
