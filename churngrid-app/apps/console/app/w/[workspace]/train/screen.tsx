'use client';
import { can, type LeaveOut, type Method, whoCan } from '@churngrid/contract';
import { Badge, Button, Card, Checkbox, Empty, Field, Message, Progress, TextField, useToast } from '@churngrid/ui';
import { Busy, Chip, CircleAlert, CircleCheck, TriangleAlert } from '@churngrid/ui/icons';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { useAt } from '../../../../lib/add-file.tsx';
import { ask, Refused, useForm, valuesOf } from '../../../../lib/ask.ts';
import { Moment } from '../../../../lib/frame.tsx';
import { useOf } from '../../../../lib/goals.tsx';
import { useHere } from '../../../../lib/inside.tsx';
import { useEnded, useLive } from '../../../../lib/live.ts';
import { type CheckLine, METHODS, type TrainPage, VersionTable } from '../../../../lib/models.tsx';
import { isAsking, LookupStatus, type Lookups, lookupNews, type Service } from '../../../../lib/outside.tsx';
import { Foot, Title, useGuide } from '../../../../lib/setup.tsx';
import type { Training } from '../../../../lib/told.ts';

export function Screen() {
  const { me, organisation, to, watch, read: readHere } = useHere();
  const guide = useGuide();
  const at = useAt();
  const say = useToast();
  const { page: found, problem, busy, read, doing } = useLive<TrainPage>(useOf()('train'));
  const [failed, setFailed] = useState('');
  const page = found && failed && !found.fresh ? { ...found, problem: found.problem ?? failed } : found;
  /** Seen at work during this visit, so that its end is news. */
  const [seen, setSeen] = useState<string>();
  const { goal, training } = page ?? {};
  const working = training?.status === 'working' || training?.status === 'stopping' ? training : undefined;
  useEffect(() => {
    if (working) setSeen(working.id);
  }, [working]);
  // Nobody has to ask for the checks. A page that is only looked at gets them too
  const waits = isAsking(page?.companies) ? 'Companies House' : isAsking(page?.jev) ? 'Jev' : undefined;
  const due = Boolean(
    page?.map && page.recipe && !page.fitting && !page.fresh && !page.checking && !page.problem && !waits,
  );
  useEffect(() => {
    if (!due || !goal) return;
    ask(`${at}/train/check`, { goal: goal.id }, me.token).then(read, (e) => {
      if (!(e instanceof Refused)) throw e;
      setFailed(e.message);
    });
  }, [due, goal, at, me.token, read]);

  // Whoever waits for it in the setup guide sees at once how good it is
  const done = guide?.step === 'train' && training?.status === 'done' && seen === training.id;
  const looking = can(organisation.role, 'build') ? undefined : whoCan('build');
  const next = useRef<() => Promise<void>>(undefined);
  // Somebody who only looks sees how far the others have come
  next.current = looking ? readHere : guide?.next;
  useEffect(() => {
    if (!done) return;
    next.current?.().catch((e) => {
      if (!(e instanceof Refused)) throw e;
      say(e.message, 'bad');
    });
  }, [done, say]);

  if (!page) return problem ? <Message tone="bad">{problem}</Message> : <Moment />;
  const { map, recipe, fitting, checks, fresh } = page;
  const send = (path: string, body: object, done?: (said: { setting: string; number: number }) => string) =>
    doing(path, async () => {
      try {
        const said = await ask<{ setting: string; number: number }>(`${at}/train/${path}`, body, me.token);
        if (done) say(done(said));
      } catch (e) {
        if (!(e instanceof Refused)) throw e;
        say(e.message, 'bad');
      }
    });
  if (!map || !recipe)
    return (
      <>
        <Title title="Train">
          A version learns from your own history which {page.goal.question.nouns} are likely to{' '}
          {page.goal.question.will}.
        </Title>
        <Card>
          {map ? (
            <Empty
              icon={fitting?.working ? Turning : Chip}
              title={fitting?.working ? 'ChurnGrid is suggesting the steps' : 'There are no steps yet'}
              actions={
                <Link className="btn" href={to('recipe')}>
                  Open the recipe
                </Link>
              }
            >
              {fitting?.problem ?? 'The recipe turns your tables into facts. Training can start once it is there.'}
            </Empty>
          ) : (
            <Empty
              icon={Chip}
              title="Map your data first"
              actions={
                <Link className="btn primary" href={to('map')}>
                  Open the data map
                </Link>
              }
            >
              ChurnGrid needs to know which column has the ID and which has the outcome.
            </Empty>
          )}
        </Card>
        <Foot why={map ? 'There are no steps yet' : 'There is no data map yet'} />
      </>
    );
  const stopped = checks?.some((c) => c.level === 'stop') ?? false;
  const ready = fresh && !stopped;
  const blocked = ready
    ? undefined
    : fresh
      ? 'Settle what stops training first'
      : fitting && !fitting.working
        ? 'The recipe does not fit the data map yet'
        : waits
          ? `${waits} is still being asked`
          : page.problem
            ? 'The data could not be checked'
            : 'The data is being checked';
  const [newest] = page.versions;
  return (
    <>
      <Title title="Train">
        {page.goal.question.name}. Uses data map v{map} and recipe v{recipe}.
        {looking && ' You can look at it here, but not train.'}
      </Title>
      {problem && <Message tone="bad">{problem}</Message>}
      <LookupStatus of="companies" state={page.companies} />
      <LookupStatus of="jev" state={page.jev} />
      {page.drafts && (
        <Message
          tone="info"
          actions={
            <>
              <Link className="btn sm" href={to('map')}>
                Data map
              </Link>
              <Link className="btn sm" href={to('recipe')}>
                Recipe
              </Link>
            </>
          }
        >
          There are unsaved changes in the data map or the recipe. Training uses the saved versions.
        </Message>
      )}
      {fitting && (
        <Message
          tone={fitting.working ? 'info' : 'bad'}
          actions={
            !fitting.working && (
              <Link className="btn sm" href={to('recipe')}>
                Open the recipe
              </Link>
            )
          }
        >
          {fitting.working
            ? `The steps are being fitted to data map v${map}. The data is checked after that.`
            : `The steps could not be fitted to data map v${map}.`}
        </Message>
      )}
      <News of="companies" state={page.companies} />
      <News of="jev" state={page.jev} />
      {training && !working && !(guide && training.status === 'done') && (
        <Ended {...{ training, seen: seen === training.id }} />
      )}
      {guide?.step === 'train' && blocked && !working && (
        <Message
          tone={stopped ? 'warn' : 'info'}
          actions={
            <Link className="btn sm" href={to('train')}>
              See what was found
            </Link>
          }
        >
          {blocked}. Nothing can be trained before that.
        </Message>
      )}
      {guide?.step === 'train' && newest && !working && (
        <Message tone="ok" title={`Version ${newest.number} is ready.`}>
          {looking ? 'Continue to see how good it is.' : 'Continue to see how good it is, or train another.'}
        </Message>
      )}
      <div className={guide ? 'stack' : 'cols'}>
        {guide?.step !== 'train' && (
          <Ready
            page={page}
            stopped={stopped}
            why={looking}
            stuck={Boolean(fitting && !fitting.working)}
            waits={waits}
            busy={busy}
            again={() => {
              setFailed('');
              send('check-again', { goal: page.goal.id });
            }}
            leaveOut={(what) =>
              send(
                'leave-out',
                { goal: page.goal.id, what },
                (said) => `Left out. ${said.setting === 'map' ? 'Data map' : 'Recipe'} v${said.number} saved`,
              )
            }
            sources={to('sources')}
          />
        )}
        {guide?.step === 'check' ? null : working ? (
          <Card
            title="Training a version"
            about={working.mine && 'You can go to other pages here. You are told when it is done.'}
          >
            <div className="stack">
              <div role="status">
                {working.status === 'stopping' ? 'Cancelling' : (working.doing ?? 'Waiting to start')}
              </div>
              <Progress percent={working.progress} label="Training" />
              <div className="row">
                <Button
                  why={looking}
                  busy={busy === 'cancel' || working.status === 'stopping'}
                  onClick={() => send('cancel', { training: working.id })}
                >
                  Cancel
                </Button>
                <span className="muted small">Started by {working.person}</span>
              </div>
            </div>
          </Card>
        ) : (
          <Train
            why={looking ?? blocked}
            again={Boolean(guide && newest)}
            start={async (form) => {
              try {
                await ask(`${at}/train`, { goal: page.goal.id, ...form }, me.token);
                watch();
              } finally {
                // Also when it is refused, because then something has changed that this page does not show yet
                await read();
              }
            }}
          />
        )}
      </div>
      {newest && !guide && (
        <Card
          title="Newest versions"
          flush
          actions={
            <Link className="link" href={to('versions')}>
              All versions
            </Link>
          }
        >
          <VersionTable versions={page.versions} goal={page.goal} />
        </Card>
      )}
      <Foot
        why={
          guide?.step === 'check'
            ? blocked
            : working
              ? 'A version is being trained'
              : newest
                ? undefined
                : 'Train a version first'
        }
      />
    </>
  );
}

function News({ of, state }: { of: Service; state: Lookups | null }) {
  const { to } = useHere();
  const news = state && lookupNews(of, state);
  if (!news) return null;
  const waits = isAsking(state);
  return (
    <Message
      tone={news.tone}
      actions={
        <Link className="btn sm" href={to(waits ? 'recipe' : 'connections')}>
          {waits ? 'Open the recipe' : 'Open Connections'}
        </Link>
      }
    >
      {news.text}
      {waits && ' The data is checked after that.'}
    </Message>
  );
}

function Ended({ training, seen }: { training: Training; seen: boolean }) {
  const { to } = useHere();
  if (training.status === 'failed')
    return (
      <Message tone="bad" title="The last training did not finish.">
        {training.problem} Nothing was saved.
      </Message>
    );
  if (!seen) return null;
  if (training.status === 'cancelled') return <Message tone="info">Training cancelled. Nothing was saved.</Message>;
  return (
    <Message
      tone="ok"
      title={`Version ${training.version} is ready.`}
      actions={
        <Link className="btn sm" href={to(`versions/${training.version}`)}>
          See how good it is
        </Link>
      }
    >
      Nothing uses it until somebody puts it live.
    </Message>
  );
}

const Turning = () => <Busy className="ic spin" />;
const LEVELS = {
  ok: { tone: 'ok', icon: CircleCheck, name: 'Fine' },
  warn: { tone: 'warn', icon: CircleAlert, name: 'Take note' },
  stop: { tone: 'bad', icon: TriangleAlert, name: 'Stops training' },
} as const;
const ORDER = ['stop', 'warn', 'ok'];
function Ready(props: {
  page: TrainPage;
  stopped: boolean;
  why: string | undefined;
  /** Nothing is checked until somebody has put the recipe right. */
  stuck: boolean;
  /** Nor while answers are on their way: who is still being asked. */
  waits: string | undefined;
  busy: string;
  again: () => void;
  leaveOut: (what: LeaveOut) => void;
  sources: string;
}) {
  const { page, stopped, why, stuck, waits, busy } = props;
  const { checks, fresh, problem } = page;
  const title = useGuide() ? 'What was checked' : 'Is the data good enough?';
  useEnded(!fresh && !problem, !problem && `The data check is done.${stopped ? ' Something stops training.' : ''}`);
  if (problem)
    return (
      <Card title={title}>
        <Message
          tone="bad"
          title="The data could not be checked."
          actions={
            <Button small why={why} busy={busy === 'check-again'} onClick={props.again}>
              Try again
            </Button>
          }
        >
          {problem}
        </Message>
      </Card>
    );
  if (!checks)
    return (
      <Card title={title}>
        <div role="status">
          {stuck ? (
            <Empty icon={Chip} title="Not checked yet">
              It is checked once the recipe fits the data map.
            </Empty>
          ) : waits ? (
            <Empty icon={Turning} title={`Waiting for ${waits}`}>
              The data is checked after that. You can leave this page meanwhile. To train without these facts, switch
              the step off in the recipe.
            </Empty>
          ) : (
            <Empty icon={Turning} title="Checking every record">
              This can take a minute.
            </Empty>
          )}
        </div>
      </Card>
    );
  const next = (line: CheckLine) =>
    line.next?.do === 'leave-out' ? (
      <Button
        small
        why={why ?? (fresh ? undefined : 'This was found before something changed')}
        busy={busy === 'leave-out'}
        onClick={() => line.next?.do === 'leave-out' && props.leaveOut(line.next.what)}
      >
        Leave it out<span className="sr">: {line.title}</span>
      </Button>
    ) : line.next ? (
      <Link className="btn sm" href={props.sources}>
        Add a source<span className="sr">: {line.title}</span>
      </Link>
    ) : null;
  return (
    <Card
      title={title}
      flush
      about={
        !fresh ? (
          <span role="status">
            {stuck
              ? 'This is what was found before something changed.'
              : waits
                ? `This is what was found before. It is checked again once ${waits} has answered.`
                : 'Something has changed, so the data is being checked again.'}
          </span>
        ) : stopped ? (
          'Not yet. Settle what stops training first, because the result would mislead you.'
        ) : (
          'Yes. Here is what was checked.'
        )
      }
    >
      <ul className={fresh ? 'list wrap' : 'list wrap old'}>
        {[...checks]
          .sort((a, b) => ORDER.indexOf(a.level) - ORDER.indexOf(b.level))
          .map((line) => {
            const { tone, icon, name } = LEVELS[line.level];
            return (
              <li key={line.title}>
                <Badge tone={tone} icon={icon} only>
                  {name}
                </Badge>
                <div className="grow">
                  <strong className="wrap">{line.title}</strong>{' '}
                  {line.level === 'stop' && (
                    <span aria-hidden="true">
                      <Badge tone={tone}>{name}</Badge>
                    </span>
                  )}
                  <div className="muted small wrap">{line.text}</div>
                </div>
                {next(line)}
              </li>
            );
          })}
      </ul>
    </Card>
  );
}

const ABOUT: Record<Method, string> = {
  boosted_trees: 'Usually the most accurate. Finds combinations of facts.',
  random_forest: 'Steady and hard to fool.',
  logistic_regression: 'The simplest. A good test of whether the others earn their place.',
};
function Train(props: {
  why: string | undefined;
  /** There is one already, and going on comes first. */
  again: boolean;
  start: (form: { methods: Method[]; note: string }) => Promise<void>;
}) {
  const ref = useRef<HTMLFormElement>(null);
  const { busy, faults, message, run } = useForm(ref);
  const all = Object.keys(METHODS) as Method[];
  return (
    <Card
      title="Train a version"
      about="It learns from one part of your history, then is tested on a part it has never seen."
    >
      <form
        ref={ref}
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          const form = valuesOf(ref.current);
          run(() => props.start({ methods: all.filter((m) => form[m]), note: form.note ?? '' }));
        }}
      >
        {message && <Message tone="bad">{message}</Message>}
        <fieldset
          name="methods"
          // Has the focus when nothing is chosen
          tabIndex={-1}
          aria-describedby={faults.methods && 'methods-fault'}
          className="stack sm plain"
        >
          <legend className="lab">Methods to compare</legend>
          {all.map((m) => (
            <Checkbox key={m} name={m} defaultChecked>
              <strong>{METHODS[m]}</strong>
              <br />
              <span className="muted small">{ABOUT[m]}</span>
            </Checkbox>
          ))}
          {faults.methods && (
            <p className="err" id="methods-fault" role="alert">
              {faults.methods}
            </p>
          )}
        </fieldset>
        <Field
          label="What is new in this version"
          hint="Optional. It is shown in the list of versions."
          error={faults.note}
        >
          <TextField name="note" maxLength={400} placeholder="Added support tickets" />
        </Field>
        <div className="row">
          <Button {...(!props.again && { kind: 'primary' as const })} type="submit" why={props.why} busy={busy}>
            Train
          </Button>
          <span className="muted small">{props.why ?? 'This can take some minutes.'}</span>
        </div>
      </form>
    </Card>
  );
}
