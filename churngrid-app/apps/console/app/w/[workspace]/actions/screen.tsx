'use client';
import { aOf } from '@churngrid/contract';
import { Button, Card, Empty, Head, Message, Pager, Segmented, Strip, Toggle } from '@churngrid/ui';
import { Plus, Tasks } from '@churngrid/ui/icons';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useState } from 'react';
import { type ActionsPage, ActionTable, NewAction, useWhyNot } from '../../../../lib/actions.tsx';
import { Moment } from '../../../../lib/frame.tsx';
import { useOf } from '../../../../lib/goals.tsx';
import { useHere } from '../../../../lib/inside.tsx';
import { useLive } from '../../../../lib/live.ts';
import { Untested } from '../../../../lib/scores.tsx';
import { many, number } from '../../../../lib/sources.ts';

const DAYS = { open: 'Due', done: 'Done', all: 'Due or done' } as const;
type Shown = keyof typeof DAYS;

/** What is wanted is in the address, so that it is still there when somebody comes back from a client. */
export function Screen() {
  return (
    <Suspense fallback={<Moment />}>
      <Everything />
    </Suspense>
  );
}

function Everything() {
  const { to } = useHere();
  const given = useSearchParams();
  const show = given.get('show') ?? '';
  const wanted = {
    show: (show in DAYS ? show : 'open') as Shown,
    mine: given.get('mine') === 'true',
    page: Math.max(0, Math.trunc(Number(given.get('page'))) || 0),
  };
  const setWanted = (change: Partial<typeof wanted>) => {
    const next = { ...wanted, page: 0, ...change };
    history.replaceState(null, '', to(`actions?show=${next.show}&mine=${next.mine}&page=${next.page}`));
  };
  const [adding, setAdding] = useState(false);
  const why = useWhyNot();
  const { page, problem, busy, doing } = useLive<ActionsPage>(
    useOf()('actions', { show: wanted.show, mine: String(wanted.mine), page: String(wanted.page) }),
  );
  // What was on this page may have been finished since
  const last = page ? Math.max(0, Math.ceil(page.found / page.size) - 1) : wanted.page;
  // biome-ignore lint/correctness/useExhaustiveDependencies: goes to the last page there is, once for each answer
  useEffect(() => {
    if (wanted.page > last) setWanted({ page: last });
  }, [last, wanted.page]);
  if (!page) return problem ? <Message tone="bad">{problem}</Message> : <Moment />;
  const { goal, counts, all } = page;
  const { noun, nouns, stay } = goal.question;
  const known = all.stayed + all.left;
  return (
    <>
      <Head
        title="Actions"
        actions={
          <Button
            kind="primary"
            icon={Plus}
            why={why ?? (page.scored ? undefined : `An action begins with a score. No ${noun} has one yet.`)}
            onClick={() => setAdding(true)}
          >
            New action
          </Button>
        }
      >
        Who is doing what about {nouns} at risk, and what happened. Each one keeps the score that prompted it.{' '}
        <Link href={to('impact')}>Did it work?</Link>
      </Head>
      {problem && <Message tone="bad">{problem}</Message>}
      <Untested by={page.actions} question={goal.question} />
      <Strip
        items={[
          { name: 'open', value: number(all.open) },
          { name: 'overdue', value: number(all.overdue) },
          ...(known > 0
            ? [
                {
                  name: `${stay}, of those where it is known. A count, not proof`,
                  value: `${number(all.stayed)} of ${number(known)}`,
                },
              ]
            : []),
        ]}
      />
      <Card flush>
        <div className="filters inset row apart">
          <Segmented
            label="Which actions"
            value={wanted.show}
            onChange={(show) => setWanted({ show: show as Shown })}
            options={[
              { value: 'open', label: `Open (${number(counts.open)})` },
              { value: 'done', label: `Done (${number(counts.done)})` },
              { value: 'all', label: 'All' },
            ]}
          />
          <Toggle checked={wanted.mine} onChange={(mine) => setWanted({ mine })}>
            Only mine
          </Toggle>
          <p className="sr" role="status">
            {many(page.found, 'action')} found
          </p>
        </div>
        {page.actions.length === 0 ? (
          <Empty
            icon={Tasks}
            title={
              wanted.mine ? 'None of these are yours' : wanted.show === 'done' ? 'Nothing is done yet' : 'Nothing to do'
            }
            actions={
              wanted.mine ? (
                <Button onClick={() => setWanted({ mine: false })}>Show everyone’s</Button>
              ) : (
                <Link className="btn" href={to(page.scored ? 'clients' : 'overview')}>
                  {page.scored ? `See ${nouns}` : 'See what is next'}
                </Link>
              )
            }
          >
            {wanted.mine
              ? 'What others do is hidden.'
              : page.scored
                ? why
                  ? `What people plan to do about ${nouns} at risk shows here.`
                  : `Open ${aOf(noun)} to see why it is at risk, and create an action there. Or select several in the list of ${nouns}.`
                : `Once a version is live and every ${noun} has a score, you can note here what somebody will do about it.`}
          </Empty>
        ) : (
          <>
            <ActionTable {...{ page, busy, doing }} named days={DAYS[wanted.show]} />
            <Pager page={wanted.page} size={page.size} total={page.found} onPage={(page) => setWanted({ page })} />
          </>
        )}
      </Card>
      {adding && (
        <NewAction
          whom={[]}
          onClose={() => setAdding(false)}
          onDone={() => {
            setAdding(false);
            doing('', async () => {});
          }}
        />
      )}
    </>
  );
}
