'use client';
import { can, type DriftResult, pastAlone, percent, RESTS, whoCan } from '@churngrid/contract';
import {
  Badge,
  Button,
  Card,
  Checkbox,
  Empty,
  Field,
  Head,
  Message,
  Pager,
  Table,
  TextField,
  useToast,
} from '@churngrid/ui';
import { Calendar, CircleAlert, CircleCheck, Refresh, TriangleAlert } from '@churngrid/ui/icons';
import Link from 'next/link';
import { useRef, useState } from 'react';
import { useAt } from '../../../../lib/add-file.tsx';
import { ask, type Refused, useForm, valuesOf } from '../../../../lib/ask.ts';
import { Moment } from '../../../../lib/frame.tsx';
import { useOf } from '../../../../lib/goals.tsx';
import { useUnsaved } from '../../../../lib/here.tsx';
import { useHere } from '../../../../lib/inside.tsx';
import { useEnded, useLive } from '../../../../lib/live.ts';
import { many, number } from '../../../../lib/sources.ts';
import { day } from '../../../../lib/time.ts';
import { LookState, type MonitorPage, NoVersion } from '../../../../lib/watching.tsx';

export function Screen() {
  const { me, organisation, to } = useHere();
  const at = useAt();
  const say = useToast();
  const { page, problem, busy, doing } = useLive<MonitorPage>(useOf()('monitor'));
  const going = Boolean(page?.drift.working || page?.past.working);
  // Also when it has found nothing new
  useEnded(going, !page?.drift.problem && !page?.past.problem && 'The check is done');
  if (!page) return problem ? <Message tone="bad">{problem}</Message> : <Moment />;
  const { live, goal, drift } = page;
  const check = async () => {
    try {
      await ask(`${at}/monitor/check`, { goal: goal.id }, me.token);
    } catch (e) {
      say((e as Refused).message, 'bad');
    }
  };
  const mayNot = can(organisation.role, 'build') ? undefined : whoCan('build');
  return (
    <>
      <Head
        title="Monitoring"
        actions={
          live && (
            <>
              <Button
                icon={Refresh}
                why={mayNot}
                busy={going || busy === 'check'}
                onClick={() => doing('check', check)}
              >
                Check now
              </Button>
              <Link className="btn" href={to('train')}>
                Train a new version
              </Link>
            </>
          )
        }
      >
        Checks once a day that the live version still fits your data, and that past scores came true.
        {drift.said && ` Last checked on ${day(drift.said.day)}.`}
      </Head>
      {problem && <Message tone="bad">{problem}</Message>}
      {live ? (
        <>
          <LookState look={drift} live={live.number} what="the check of your data" />
          <State {...{ page, live }} />
          <div className="cols">
            <Past page={page} />
            {drift.said && <Drift result={drift.said.result} />}
          </div>
        </>
      ) : (
        <NoVersion>Once one is, ChurnGrid watches here whether its scores stay right.</NoVersion>
      )}
      <Rules {...{ page }} onSaved={() => doing('rules')} />
    </>
  );
}

function State({ page, live }: { page: MonitorPage; live: NonNullable<MonitorPage['live']> }) {
  const { to } = useHere();
  const { worth, newer, training, rules, drift } = page;
  if (!worth) {
    // Nothing is known about today when the check did not end
    if (drift.said?.version !== live.number || drift.problem) return null;
    const moved = drift.said.result.facts.filter((f) => f.state !== 'steady').length;
    const over = drift.said.result.facts.filter((f) => f.state !== 'steady' && f.change >= rules.drift_at).length;
    const trained = `Version ${live.number} was trained ${live.age === 0 ? 'today' : `${many(live.age, 'day')} ago`}.`;
    if (over > 0)
      return (
        <Message tone="info" title="Too early to train again.">
          {many(over, 'fact')} {over === 1 ? 'is' : 'are'} already different from the data that version {live.number}{' '}
          learned from. A new version would learn from nearly the same data, so this counts once version {live.number}{' '}
          is {RESTS} days old. {trained}
        </Message>
      );
    return moved === 0 ? (
      <Message tone="ok" title="Nothing needs doing.">
        The data looks like the data that version {live.number} learned from. {trained}
      </Message>
    ) : (
      <Message tone="info" title="No rule is reached yet.">
        {many(moved, 'fact')} {moved === 1 ? 'has' : 'have'} moved away from the data that version {live.number} learned
        from, all by less than your rule of {rules.drift_at}. {trained}
      </Message>
    );
  }
  const { facts, age } = worth;
  const why = [
    ...(facts.length > 0
      ? [
          `${many(facts.length, 'fact')} ${facts.length === 1 ? 'is' : 'are'} different from the data it learned from: ${facts.slice(0, 2).join(', ')}${facts.length > 2 ? ` and ${number(facts.length - 2)} more` : ''}.`,
        ]
      : []),
    ...(age === null
      ? []
      : [`Version ${live.number} was trained ${age} days ago, and your rule is ${rules.every_days} days.`]),
  ];
  const next = training
    ? 'A version is being trained now.'
    : newer !== null
      ? `Version ${newer} is trained and waits for somebody to look at it. It goes live only when a person says so.`
      : rules.auto
        ? `ChurnGrid trains one by itself, at most once in ${RESTS} days.`
        : 'Your rules say that a person starts the training.';
  return (
    <Message
      tone="warn"
      title="A new version is worth training."
      actions={
        newer !== null &&
        !training && (
          <Link className="btn sm" href={to(`versions/${newer}`)}>
            See version {newer}
          </Link>
        )
      }
    >
      {why.join(' ')} {next}
    </Message>
  );
}

function Past({ page: { past, dated, goal, live, copied } }: { page: MonitorPage }) {
  const { to } = useHere();
  const { nouns, past: left } = goal.question;
  const result = past.said?.result;
  const sum = (what: 'gone_from_data' | 'expected' | 'left') => result?.runs.reduce((all, r) => all + r[what], 0) ?? 0;
  const gone = sum('gone_from_data');
  const off = sum('left') > 0 ? sum('expected') / sum('left') - 1 : 0;
  const problem = (
    <Message tone="bad" title="The last look at past scores did not finish.">
      {past.problem} It is tried again after the next scoring run.
    </Message>
  );
  return (
    <Card
      title="Did past scores come true?"
      about="The first scoring run of each month, once its days have passed."
      flush={Boolean(result?.runs.length)}
    >
      {!dated ? (
        <Empty
          icon={Calendar}
          title="Nobody can say"
          actions={
            <Link className="btn" href={to('map')}>
              Open the data map
            </Link>
          }
        >
          This needs the days on which {nouns} {left}. The live version learned from a column that only says yes or no.
          Choose a date column in the data map, train again, and put the new version live.
        </Empty>
      ) : !result?.runs.length ? (
        past.problem ? (
          problem
        ) : past.working ? (
          <Empty icon={Calendar} title="Working on past scores">
            This can take a few minutes.
          </Empty>
        ) : (
          <Empty icon={Calendar} title="Too soon to tell">
            The first answer comes once your data goes {live?.horizon} days beyond the first scoring run.
            {copied && ` It goes up to ${day(copied)} now.`}
          </Empty>
        )
      ) : (
        <>
          {past.problem && <div className="inset">{problem}</div>}
          <Table
            label="Past scores and what happened"
            dense
            rows={[...result.runs].reverse()}
            rowKey={(r) => r.id}
            columns={[
              { title: 'Scored', cell: (r) => day(r.day) },
              { title: 'Version', number: true, cell: (r) => r.version },
              { title: 'Expected', number: true, cell: (r) => number(Math.round(r.expected)) },
              { title: pastAlone(left), number: true, cell: (r) => number(r.left) },
              {
                title: 'High risk, and right',
                number: true,
                cell: (r) => (r.high ? `${number(r.high_left)} of ${number(r.high)}` : 'None'),
              },
            ]}
          />
          <p className="hint inset">
            {sum('left') === 0
              ? `None of these ${nouns} ${left}. About ${many(Math.round(sum('expected')), 'was expected', 'were expected')}.`
              : Math.abs(off) < 0.1
                ? 'Close, over all of these runs together.'
                : `Over all of these runs together, about ${percent(Math.abs(off))} ${off > 0 ? 'more' : 'fewer'} were expected than ${left}.`}{' '}
            {gone > 0 &&
              `This is without ${nouns} that are not in the data any more, because nobody can say what became of them.`}
          </p>
        </>
      )}
    </Card>
  );
}

const STATES = {
  steady: { tone: 'ok', icon: CircleCheck, name: 'Steady' },
  shifting: { tone: 'info', icon: CircleAlert, name: 'Shifting' },
  changed: { tone: 'warn', icon: TriangleAlert, name: 'Changed' },
} as const;
const SHOWN = 10;
function Drift({ result }: { result: DriftResult }) {
  const [at, setAt] = useState(0);
  return (
    <Card
      title="Has the data changed?"
      about="Each fact on the day of the last check, against the data that the version learned from. A change score of 0.25 or more is a clear change."
      flush
    >
      <Table
        label="Facts and how far they have changed"
        dense
        rows={result.facts.slice(at * SHOWN, (at + 1) * SHOWN)}
        rowKey={(f) => f.fact}
        columns={[
          { title: 'Fact', cell: (f) => f.label },
          { title: 'Change score', number: true, cell: (f) => f.change.toFixed(2) },
          {
            title: 'Status',
            cell: (f) => {
              const { name, ...look } = STATES[f.state];
              return <Badge {...look}>{name}</Badge>;
            },
          },
        ]}
      />
      {result.facts.some((f) => f.state === 'steady' && f.change >= 0.1) && (
        <p className="hint inset">
          With few records luck alone moves this score, so a fact can be steady with a high one.
        </p>
      )}
      <Pager page={at} size={SHOWN} total={result.facts.length} onPage={setAt} />
    </Card>
  );
}

function Rules({ page: { rules, goal }, onSaved }: { page: MonitorPage; onSaved: () => Promise<void> }) {
  const { me, organisation } = useHere();
  const at = useAt();
  const say = useToast();
  const form = useRef<HTMLFormElement>(null);
  const { busy, faults, message, run, clear } = useForm(form);
  const why = can(organisation.role, 'config') ? undefined : whoCan('config');
  const [unsaved, setUnsaved] = useState(false);
  useUnsaved(unsaved);
  // What somebody is typing stays on top of the version it began with, so that saving it says when there is a newer one
  const [from, setFrom] = useState(rules);
  if (!unsaved && from !== rules) setFrom(rules);
  return (
    <Card
      title="Retraining rules"
      about={`Last changed by ${rules.person} on ${day(rules.at)}. A new version is only ever suggested. A person decides whether it goes live.`}
    >
      {/* Begins again with what was saved, and not at each look at the page */}
      <form
        key={from.number}
        ref={form}
        className="stack"
        noValidate
        onChange={() => {
          const now = valuesOf(form.current);
          const same = now.drift_at === String(from.drift_at) && now.every_days === String(from.every_days);
          setUnsaved(!same || Boolean(now.auto) !== from.auto);
        }}
        onSubmit={(e) => {
          e.preventDefault();
          run(async () => {
            const { drift_at = '', every_days = '', auto } = valuesOf(form.current);
            const asNumber = (text: string) => (text.trim() ? Number(text.trim().replace(',', '.')) : null);
            await ask(
              `${at}/monitor/rules`,
              {
                ...{ goal: goal.id, seen: from.number, auto: Boolean(auto) },
                ...{ drift_at: asNumber(drift_at), every_days: asNumber(every_days) },
              },
              me.token,
            );
            setUnsaved(false);
            await onSaved();
            say('Rules saved');
          });
        }}
      >
        {message && <Message tone="bad">{message}</Message>}
        {/* While it is being saved, the newer version may be their own */}
        {unsaved && !busy && from.number !== rules.number && (
          <div role="status">
            <Message
              tone="warn"
              title="Somebody else has changed these rules."
              actions={
                <Button
                  small
                  onClick={() => {
                    clear();
                    setUnsaved(false);
                  }}
                >
                  Show theirs
                </Button>
              }
            >
              What you typed is still here, but cannot be saved over theirs. Look at theirs, then make your change
              again.
            </Message>
          </div>
        )}
        <div className="fields even">
          <Field label="Suggest training when a change score reaches" error={faults.drift_at} hint="Usually 0.25.">
            <TextField
              name="drift_at"
              inputMode="decimal"
              defaultValue={String(from.drift_at)}
              disabled={Boolean(why)}
            />
          </Field>
          <Field
            label="Or when the live version is this many days old"
            error={faults.every_days}
            hint="Counted from the day it was trained."
          >
            <TextField
              name="every_days"
              inputMode="numeric"
              defaultValue={String(from.every_days)}
              disabled={Boolean(why)}
            />
          </Field>
        </div>
        <Checkbox name="auto" value="yes" defaultChecked={from.auto} why={why}>
          Train the suggested version by itself, ready for a person to look at
        </Checkbox>
        <div className="row">
          <Button type="submit" busy={busy} why={why}>
            Save the rules
          </Button>
        </div>
      </form>
    </Card>
  );
}
