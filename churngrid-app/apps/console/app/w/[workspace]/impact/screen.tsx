'use client';
import {
  type ActionKind,
  actionName,
  aOf,
  capital,
  pastAlone,
  percent,
  type Question,
  short,
} from '@churngrid/contract';
import { Badge, Card, Empty, Figures, Head, KeyValues, Message, Pager, Pairs, Table, type Tone } from '@churngrid/ui';
import { CircleAlert, CircleCheck, CircleDot, Clock, type Icon, Scales } from '@churngrid/ui/icons';
import Link from 'next/link';
import { useState } from 'react';
import { Moment } from '../../../../lib/frame.tsx';
import { useOf } from '../../../../lib/goals.tsx';
import { useHere } from '../../../../lib/inside.tsx';
import { useEnded, useLive } from '../../../../lib/live.ts';
import { ClientLink } from '../../../../lib/scores.tsx';
import { many, number } from '../../../../lib/sources.ts';
import { day } from '../../../../lib/time.ts';
import { type Effect, type Impact, type ImpactPage, LookState, NoVersion } from '../../../../lib/watching.tsx';

/** As in the engine (FR-145, FR-146). */
const SETTLE = 14;
const [CONTACTS, LEFT] = [30, 10];
const FEW = 10;
const inHundred = (share: number | null) => Math.round((share ?? 0) * 100);

export function Screen() {
  const { to } = useHere();
  const [at, setAt] = useState(0);
  const { page, problem } = useLive<ImpactPage>(useOf()('impact', { page: String(at) }));
  useEnded(Boolean(page?.look.working), !page?.look.problem && 'The comparison is ready');
  if (!page) return problem ? <Message tone="bad">{problem}</Message> : <Moment />;
  const { live, look, goal, horizon, finished } = page;
  const { question } = goal;
  const { nouns, past } = question;
  const said = look.said?.result;
  const actions = to('actions');
  const head = (
    <Head title="Did it work?" above={<Link href={actions}>Actions</Link>}>
      Compares {nouns} you contacted with similar ones you did not, over the same {horizon} days.
      {look.said && ` Worked out on ${day(look.said.day)}.`}
    </Head>
  );
  if (live === null)
    return (
      <>
        {head}
        <NoVersion>
          Two {nouns} are similar when they had the same chance to {question.will}. That needs a version that is live.
        </NoVersion>
      </>
    );
  if (!page.dated || finished === 0)
    return (
      <>
        {head}
        <Card>
          <Empty
            icon={Scales}
            title={page.dated ? 'No finished actions yet' : 'This question cannot be compared yet'}
            actions={
              <Link className="btn primary" href={page.dated ? actions : to('map')}>
                {page.dated ? 'See the actions' : 'Open the data map'}
              </Link>
            }
          >
            {page.dated
              ? `Finish an action and it is counted here. The first answer comes about ${horizon + SETTLE} days after a contact.`
              : `The comparison needs the days on which ${nouns} ${past}. The live version learned from a column that only says yes or no. Choose a date column in the data map, train again, and put the new version live.`}
          </Empty>
        </Card>
        {page.dated && <Seldom {...{ page }} />}
      </>
    );
  return (
    <>
      {head}
      {problem && <Message tone="bad">{problem}</Message>}
      <LookState {...{ look, live }} what="the comparison" />
      {said && (
        <>
          <Answer {...{ page, question, horizon }} result={said} />
          <Seldom {...{ page }} />
          {said.all.contacts > 0 && <Kinds {...{ question, horizon }} result={said} />}
          <div className="cols">
            <Fair {...{ question }} all={said.all} />
            <NotCounted {...{ page, question, horizon }} skipped={said.not_used} />
          </div>
          {page.found > 0 && <Compared {...{ page, question }} at={at} onAt={setAt} />}
        </>
      )}
    </>
  );
}

const ANSWERS: Record<Effect['answer'], { short: string; tone?: Tone; icon: Icon }> = {
  more_staying: { short: 'Linked to a better result', tone: 'ok', icon: CircleCheck },
  more_leaving: { short: 'Linked to a worse result', tone: 'warn', icon: CircleAlert },
  no_clear_difference: { short: 'No clear difference', icon: CircleDot },
  too_early: { short: 'Too early to say', tone: 'info', icon: Clock },
};

function Answer(props: { page: ImpactPage; result: Impact; question: Question; horizon: number }) {
  const { page, result, question, horizon } = props;
  const { nouns, past, stay, noun } = question;
  const { all, money, not_used } = result;
  const shares = `${inHundred(all.contacted)} in 100 of the ${nouns} you contacted ${past}, against ${inHundred(all.similar)} in 100 of similar ones that nobody had contacted.`;
  const clear = all.answer === 'more_staying';
  const kept = (share: number | null) => Math.max(0, all.contacts * (share ?? 0));
  const worth = (share: number | null) => short(kept(share) * (money ?? 0) * 12);
  const wait = not_used.early;
  // As the engine counts them, with the similar ones weighed as many times as there are contacts
  const known = Math.floor(all.left + all.contacts * (all.similar ?? 0));
  return (
    <>
      <Message
        tone={
          { more_staying: 'ok', more_leaving: 'warn', no_clear_difference: 'info', too_early: 'info' }[
            all.answer
          ] as Tone
        }
        title={
          {
            more_staying: `Contact is linked to more ${nouns} that ${stay}.`,
            more_leaving: `Contact is linked to more ${nouns} that ${past}.`,
            no_clear_difference: 'No clear difference so far.',
            too_early: 'Too early to say.',
          }[all.answer]
        }
      >
        {
          {
            more_staying: `${shares} This is not proof: people choose whom to contact.`,
            more_leaving: `${shares} This can happen when people call the ones they already know about. Look at who was chosen before you change anything.`,
            no_clear_difference: `${shares} That is close enough to be luck.`,
            too_early: `It needs at least ${CONTACTS} contacts that were followed for the whole time, and at least ${LEFT} ${nouns} that ${past} among them and the similar ones together. So far there ${all.contacts === 1 ? 'is 1 contact' : `are ${number(all.contacts)} contacts`} and about ${number(known)} that ${past}${wait > 0 ? `. ${many(wait, 'more contact is', 'more contacts are')} still being followed` : ''}.`,
          }[all.answer]
        }
      </Message>
      {all.contacts > 0 && (
        <Figures
          items={[
            { name: 'Contacts compared', value: number(all.contacts), note: `Each followed for ${horizon} days` },
            {
              name: 'Difference it likely made',
              value: clear ? `About ${many(Math.round(kept(all.difference)), noun, nouns)}` : 'Not known',
              note: clear
                ? `Between ${number(Math.round(kept(all.low)))} and ${number(Math.round(kept(all.high)))}`
                : 'Shown once the difference is clear',
            },
            {
              name: 'Worth a year',
              value: clear && money !== null ? worth(all.difference) : 'Not known',
              note:
                money === null
                  ? `The data does not say what ${aOf(noun)} pays`
                  : clear
                    ? `${worth(all.low)} to ${worth(all.high)}, at the average they pay and for a whole year`
                    : 'Shown once the difference is clear',
            },
            {
              name: 'Still being followed',
              value: number(wait),
              note: page.copied ? `Your data goes up to ${day(page.copied)}` : 'Too recent to count',
            },
          ]}
        />
      )}
    </>
  );
}

/** Nothing changes by itself. Whoever looks after the source decides. */
function Seldom({ page: { seldom, goal } }: { page: ImpactPage }) {
  const { to } = useHere();
  if (!seldom) return null;
  const { noun, will } = goal.question;
  return (
    <Message
      tone="info"
      title="Copy your data at least once a week."
      actions={
        <Link className="btn sm" href={to(`sources/${seldom.id}`)}>
          {seldom.file ? 'Open the source' : 'Change the schedule'}
        </Link>
      }
    >
      “{seldom.name}” is copied less often than that. Between two copies nobody can tell when it became known that{' '}
      {aOf(noun)} would {will}, so more contacts are left out and a real difference is easily missed.
      {seldom.file && ' Add a newer file each week.'}
    </Message>
  );
}

function Kinds({ result, question, horizon }: { result: Impact; question: Question; horizon: number }) {
  const { noun, nouns, past } = question;
  const rows = [
    { name: 'All actions', ...result.all },
    ...result.kinds.map((k) => ({ ...k, name: actionName(k.kind as ActionKind, noun) })),
  ];
  const points = (share: number | null) => String(inHundred(share)).replace(/^-/, '−');
  return (
    <Card
      title="What happened after each kind of action"
      about={`Share of the ${nouns} that ${past} within the ${horizon} days.${
        rows.some((r) => r.contacts < FEW) ? ` Kinds with fewer than ${FEW} contacts have no bars.` : ''
      }`}
      flush
    >
      {result.all.contacts >= FEW && (
        <div className="inset">
          <Pairs
            names={['Contacted', 'Similar, not contacted']}
            write={(v) => (v > 0 && v < 0.01 ? 'Under 1%' : percent(v))}
            items={rows
              .filter((r) => r.contacts >= FEW)
              .map((r) => ({
                name: r.name,
                note: many(r.contacts, 'contact'),
                values: [r.contacted ?? 0, r.similar ?? 0],
              }))}
          />
        </div>
      )}
      <Table
        label="The answer for each kind of action"
        rows={rows}
        rowKey={(r) => r.name}
        columns={[
          { title: 'Action', cell: (r) => <strong>{r.name}</strong> },
          { title: 'Contacts', number: true, cell: (r) => number(r.contacts) },
          { title: pastAlone(past), number: true, cell: (r) => number(r.left) },
          {
            title: `Fewer that ${past}, in every 100`,
            number: true,
            cell: (r) =>
              r.contacts < FEW ? 'Too few' : `${points(r.difference)} (${points(r.low)} to ${points(r.high)})`,
          },
          {
            title: 'Answer',
            cell: (r) => {
              const { short, ...look } = ANSWERS[r.answer];
              return <Badge {...look}>{short}</Badge>;
            },
          },
        ]}
      />
      <p className="hint inset">
        A minus means that there were more. The range in brackets should hold 19 times in 20, for all kinds of action
        together. When it goes past zero, the difference could be luck. Under {CONTACTS} contacts it is too early,
        whatever the range says. Looked at every month, luck gives an answer sooner or later. So wait until two months
        in a row say the same before you change anything.
      </p>
    </Card>
  );
}

function Fair({ all, question }: { all: Effect; question: Question }) {
  const { noun, nouns } = question;
  return (
    <Card title="Is the comparison fair?">
      <KeyValues
        items={[
          [
            'Chance before',
            all.before === null
              ? 'Nothing is compared yet'
              : `${percent(all.before, 1)} for those contacted, ${percent(all.similar_before ?? 0, 1)} for the similar ones`,
          ],
          [
            'Matched on',
            `The same scoring run, the same version and nearly the same chance. Up to 3 similar ${nouns} each`,
          ],
          [
            'Counted from',
            `${SETTLE} days after the contact, for both. All were still ${nouns} on that day, and nothing in your data said yet what would happen`,
          ],
          ['What happened', 'By the dates in your data, and not by what people chose when they finished an action'],
        ]}
      />
      <p className="hint">
        What it cannot see is why somebody was chosen. If people pick the {nouns} they get on with, contact looks better
        than it is. A similar {noun} that somebody contacted later still counts as not contacted, which can make a real
        difference look smaller.
      </p>
    </Card>
  );
}

function NotCounted(props: { page: ImpactPage; skipped: Impact['not_used']; question: Question; horizon: number }) {
  const { skipped: s, question, horizon } = props;
  const { copied } = props.page;
  const { noun, past } = question;
  const all: [number, string][] = [
    [
      s.early,
      `Your data${copied ? `, which goes up to ${day(copied)},` : ''} ends less than ${horizon + SETTLE} days after the contact`,
    ],
    [s.repeated, `Contacted again within ${horizon} days. Only the first time counts`],
    [s.not_scored, `Not scored for ${horizon} days ahead in the 45 days before the contact`],
    [s.already_left, `${pastAlone(past)} within ${SETTLE} days of the contact`],
    [s.leaving, 'It may already have been known what would happen'],
    [s.no_copy, 'From before the first copy of your data'],
    [s.gone_from_data, 'Not in your data any more'],
    [s.alone, `No similar ${noun} to compare with`],
  ];
  const some = all.filter(([n]) => n > 0);
  return (
    <Card title="Not counted" about="Finished actions that are left out, and why." flush={some.length > 0}>
      {some.length === 0 ? (
        <p>Every finished action is counted.</p>
      ) : (
        <ul className="list">
          {some.map(([n, why]) => (
            <li key={why}>
              <strong className="num">{number(n)}</strong>
              <div className="grow">{why}</div>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function Compared(props: { page: ImpactPage; question: Question; at: number; onAt: (page: number) => void }) {
  const { page, question, at, onAt } = props;
  const { noun, past, stay } = question;
  return (
    <Card title="Every contact compared" about="So that anyone can check the sum." flush>
      <Table
        label="Contacts compared"
        rows={page.compared}
        rowKey={(c) => c.id}
        columns={[
          {
            title: capital(noun),
            cell: (c) => (
              <>
                <ClientLink id={c.record}>{c.name}</ClientLink>
                <div className="muted small">{actionName(c.kind, noun)}</div>
              </>
            ),
          },
          { title: 'Contacted', cell: (c) => day(c.on) },
          { title: 'Chance before', number: true, cell: (c) => percent(c.chance, 1) },
          {
            title: 'What happened',
            cell: (c) => <Badge tone={c.left ? 'bad' : 'ok'}>{pastAlone(c.left ? past : stay)}</Badge>,
          },
          {
            title: `Similar ones that ${past}`,
            number: true,
            cell: (c) => `${number(c.similar_left)} of ${number(c.similar)}`,
          },
        ]}
      />
      {page.found < (page.look.said?.result.all.contacts ?? 0) && (
        <p className="hint inset">
          Some of these actions have been reopened since. The next comparison leaves them out.
        </p>
      )}
      <Pager page={at} size={page.size} total={page.found} onPage={onAt} />
    </Card>
  );
}
