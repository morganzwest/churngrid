'use client';
import { can, PURPOSES, type Purpose, SETUP, type SetupStep, whoCan } from '@churngrid/contract';
import { Badge, Button, Card, Head, Message, Pick, useToast } from '@churngrid/ui';
import { Circle, CircleCheck, CircleDot } from '@churngrid/ui/icons';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { useAt } from '../../../../lib/add-file.tsx';
import { ask, Refused, useForm } from '../../../../lib/ask.ts';
import { Moment } from '../../../../lib/frame.tsx';
import { NewQuestion, PURPOSE_CHOICES, QuestionForm, type QuestionPage, useOf } from '../../../../lib/goals.tsx';
import { LiveButtons, Request } from '../../../../lib/going-live.tsx';
import { HereContext, useUnsaved } from '../../../../lib/here.tsx';
import { useHere } from '../../../../lib/inside.tsx';
import { useLive } from '../../../../lib/live.ts';
import { QUALITY, StageBadge, type VersionPage, type VersionRow } from '../../../../lib/models.tsx';
import { Foot, GuideContext, STEPS, useGuide } from '../../../../lib/setup.tsx';
import { number } from '../../../../lib/sources.ts';
import { Screen as DataMap } from '../map/screen.tsx';
import { Screen as Recipe } from '../recipe/screen.tsx';
import { Screen as Sources } from '../sources/screen.tsx';
import { Screen as Train } from '../train/screen.tsx';
import { bestOf, Drives, monthly, tested, Warnings } from '../versions/[version]/screen.tsx';

/** What each step shows. All but the first and the last are the pages that somebody uses afterwards too (FR-31). */
const PARTS: Record<SetupStep, () => ReactNode> = {
  purpose: () => <Why />,
  connect: () => <Sources />,
  map: () => <DataMap />,
  prepare: () => <Recipe />,
  check: () => <Train />,
  train: () => <Train />,
  result: () => <Result />,
};
/** Links between those pages lead to their steps while somebody is in the guide. */
const PLACES: Record<string, SetupStep> = { sources: 'connect', map: 'map', recipe: 'prepare', train: 'check' };

/** One question from nothing to a version that is live, in seven steps. */
export function Screen() {
  const here = useHere();
  const { me, organisation, goal, to, read } = here;
  const at = useAt();
  const router = useRouter();
  const asked = useSearchParams().get('step');
  const furthest = goal.setup === null ? -1 : SETUP.indexOf(goal.setup);
  const wanted = SETUP.indexOf(asked as SetupStep);
  const index = wanted < 0 ? furthest : Math.min(wanted, furthest);
  const step = SETUP[index];
  const list = useRef<HTMLOListElement>(null);
  const before = useRef(index);
  // As on a new page: from the top, with the focus on what it asks. On a phone the steps are in one row that can be longer
  useEffect(() => {
    const current = list.current?.querySelector('[aria-current]');
    current?.parentElement?.scrollIntoView({ block: 'nearest', inline: 'center' });
    if (before.current === index) return;
    before.current = index;
    document.querySelector('main')?.parentElement?.scrollTo(0, 0);
    document.querySelector<HTMLElement>('main h1')?.focus({ preventScroll: true });
  }, [index]);
  const place = (s: SetupStep) => to(`setup?step=${s}`);
  // An address without a step means another one tomorrow, and the way back would not lead anywhere
  const named = step && step !== asked ? place(step) : undefined;
  useEffect(() => {
    if (named) router.replace(named);
  }, [named, router]);
  if (!step) return <Finished />;
  const next = async () => {
    const after = SETUP[index + 1];
    if (!after) return;
    if (index === furthest) {
      await ask(`${at}/questions/step`, { goal: goal.id, step: after }, me.token);
      await read();
    }
    router.push(place(after));
  };
  const previous = SETUP[index - 1];
  // The words of a question are on every screen, so fewer people change them
  const needs = step === 'purpose' ? 'config' : 'build';
  const back = previous ? (
    <Link className="btn" href={place(previous)}>
      Back
    </Link>
  ) : (
    <Link className="btn" href={to('overview')}>
      Leave setup
    </Link>
  );
  return (
    <>
      <Head
        // Read out like the title of a new page
        key={step}
        title={STEPS[step].asks}
        above={`Setting up “${goal.question.name}”, step ${index + 1} of ${SETUP.length}`}
      >
        {can(organisation.role, needs)
          ? `${STEPS[step].how(goal.question.nouns)} Your place is kept, so you can stop at any time.`
          : `You can look at it here, but not change it. ${whoCan(needs)}`}
      </Head>
      <div className="wiz">
        <ol ref={list} aria-label="Steps of the setup">
          {SETUP.map((s, i) => {
            const [current, done] = [i === index, i < furthest];
            const Icon = current ? CircleDot : done ? CircleCheck : Circle;
            const name = (
              <>
                <Icon className="ic" />
                <span>
                  {STEPS[s].title}
                  {done && !current && <span className="sr">, done</span>}
                </span>
              </>
            );
            return (
              <li key={s}>
                {i > furthest ? (
                  <span className="to">{name}</span>
                ) : (
                  <Link
                    className={`to${done && !current ? ' done' : ''}`}
                    href={place(s)}
                    aria-current={current ? 'step' : undefined}
                  >
                    {name}
                  </Link>
                )}
              </li>
            );
          })}
        </ol>
        <div className="stack">
          <GuideContext value={{ step, last: index === furthest, next, back }}>
            <HereContext
              value={{ ...here, to: (page) => to(PLACES[page] ? `setup?step=${PLACES[page]}` : page) }}
              key={step}
            >
              {PARTS[step]()}
            </HereContext>
          </GuideContext>
        </div>
      </div>
    </>
  );
}

/** The first step: what is asked, beginning from one that is ready. */
function Why() {
  const { organisation, read: readHere } = useHere();
  const { page, setPage, problem, read } = useLive<QuestionPage>(useOf()('questions/one'));
  const [purpose, setPurpose] = useState<Purpose>();
  const [changed, setChanged] = useState(false);
  useUnsaved(purpose !== undefined || changed);
  const form = useRef<HTMLFormElement>(null);
  const { busy, ...fault } = useForm(form);
  const guide = useGuide();
  if (!page) return problem ? <Message tone="bad">{problem}</Message> : <Moment />;
  const locked = !can(organisation.role, 'config');
  const all = Object.keys(PURPOSES) as Purpose[];
  const same = all.find((p) => PURPOSES[p].question.will === page.question.will) ?? 'own';
  return (
    <>
      {problem && <Message tone="bad">{problem}</Message>}
      {!locked && (
        <Card title="Begin with one of these">
          <Pick
            options={PURPOSE_CHOICES}
            value={purpose ?? same}
            // The words that somebody has typed since stay
            onPick={(p) => p !== (purpose ?? same) && setPurpose(p)}
          />
        </Card>
      )}
      <Card
        title="In your words"
        about={
          locked
            ? 'These words are used on every screen. Owners and Admins can change them.'
            : purpose === 'own'
              ? 'These are only an example. Replace them with your own words. They are used on every screen.'
              : 'These words are used on every screen and in every email. You can change them later.'
        }
      >
        <QuestionForm
          // Another purpose is another set of words
          key={purpose ?? page.number}
          id="question"
          form={form}
          goal={page.id}
          number={page.number}
          from={purpose ? PURPOSES[purpose].question : page.question}
          locked={locked}
          fault={fault}
          onUnsaved={setChanged}
          onSaved={async (number, question) => {
            // They are kept from here on, also when nothing can be read again or going on is refused
            setPage({ ...page, number, question });
            setPurpose(undefined);
            if (number !== page.number) await Promise.all([read(), readHere()]);
            await guide?.next();
          }}
        />
      </Card>
      <Foot form={locked ? undefined : { id: 'question', busy }} />
    </>
  );
}

/** The last step: how good the newest version is in one sentence, and putting it live. */
function Result() {
  const { page, problem } = useLive<{ versions: VersionRow[] }>(useOf()('versions'));
  if (!page) return problem ? <Message tone="bad">{problem}</Message> : <Moment />;
  const [newest] = page.versions;
  return newest ? <Newest number={newest.number} /> : <Foot why="Train a version first" />;
}
function Newest(props: { number: number }) {
  const { me, organisation, goal, to, read: readHere } = useHere();
  const at = useAt();
  const router = useRouter();
  const say = useToast();
  const { page, problem, read } = useLive<VersionPage>(useOf()('versions/one', { number: String(props.number) }));
  const [busy, setBusy] = useState(false);
  const guide = useGuide();
  if (!page) return problem ? <Message tone="bad">{problem}</Message> : <Moment />;
  const { noun, past } = goal.question;
  const guessing = page.quality === 'guessing';
  const best = bestOf(page);
  const may = can(organisation.role, 'build');
  const chosen = page.stage === 'live' || page.stage === 'waiting';
  const finish = async () => {
    setBusy(true);
    try {
      await ask(`${at}/questions/finish`, { goal: goal.id }, me.token);
      say('Setup finished');
      router.push(to(chosen ? 'overview' : 'versions'));
      await readHere();
    } catch (e) {
      if (!(e instanceof Refused)) throw e;
      say(e.message, 'bad');
      setBusy(false);
    }
  };
  return (
    <>
      {problem && <Message tone="bad">{problem}</Message>}
      <Request page={page} />
      {page.behind && (
        <Message
          tone="warn"
          title="Trained before your last change."
          actions={
            may && (
              <Link className="btn sm" href={to('setup?step=train')}>
                Train again
              </Link>
            )
          }
        >
          The question, the data map or the recipe is not what this version learned with any more.
        </Message>
      )}
      <Warnings page={page} />
      <Card
        title={`Look at the one ${noun} in ten that version ${page.number} puts first, and you reach ${number(best.tenth.found)} of the ${number(best.yes)} that ${past}`}
        about={`Picking one in ten at random would find about ${number(best.tenth.by_chance)}. Tested on ${tested(page)}, which it never saw in training.${monthly(best) ? ' Each is counted once for every month of the test.' : ''}`}
        actions={
          <>
            <Badge tone={QUALITY[page.quality].tone}>{QUALITY[page.quality].name}</Badge>
            <StageBadge stage={page.stage} />
          </>
        }
        footer={
          <>
            {guessing ? (
              may && (
                <Link className="btn primary" href={to('sources')}>
                  Add a source
                </Link>
              )
            ) : (
              <LiveButtons page={page} read={read} />
            )}
            <Link className="btn" href={to(`versions/${page.number}`)}>
              See the full results
            </Link>
          </>
        }
      >
        <h3>What it relies on most</h3>
        <Drives page={page} shown={5} />
        <p className="hint">How far each fact moves a score on average, in points out of 100.</p>
      </Card>
      <div className="wizfoot">
        {guide?.back}
        <Button
          {...(page.stage === 'live' && { kind: 'primary' as const })}
          why={may ? undefined : whoCan('build')}
          busy={busy}
          onClick={finish}
        >
          {chosen ? 'Finish' : 'Finish without putting it live'}
        </Button>
      </div>
    </>
  );
}

function Finished() {
  const { organisation, goal, to } = useHere();
  const router = useRouter();
  const [adding, setAdding] = useState(false);
  return (
    <>
      <Head
        title="Setup is finished"
        actions={
          <Button why={can(organisation.role, 'config') ? undefined : whoCan('config')} onClick={() => setAdding(true)}>
            Set up another question
          </Button>
        }
      >
        {goal.live
          ? `“${goal.question.name}” is ready.`
          : `No version is live yet, so there are no scores.${can(organisation.role, 'promote') ? ' Put one live under Versions.' : ''}`}{' '}
        Every part can still be changed on its own page.
      </Head>
      <Pick
        options={[
          ...(goal.live ? [] : [{ value: 'versions', title: 'Versions', note: 'Check one and put it live' }]),
          { value: 'sources', title: 'Sources', note: 'Add or refresh data' },
          { value: 'map', title: 'Data map', note: 'What the columns mean' },
          { value: 'recipe', title: 'Recipe', note: 'Cleaning and new facts' },
          { value: 'train', title: 'Train', note: 'Make a new version' },
          { value: 'settings', title: 'Question and bands', note: 'The words, and the lines between bands' },
        ]}
        onPick={(page) => router.push(to(page))}
      />
      <NewQuestion open={adding} onClose={() => setAdding(false)} />
    </>
  );
}
