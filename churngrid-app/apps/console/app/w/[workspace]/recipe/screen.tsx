'use client';
import { can, whoCan } from '@churngrid/contract';
import { Button, Card, Dialog, Empty, Message, Toggle, useToast } from '@churngrid/ui';
import { Recipe } from '@churngrid/ui/icons';
import Link from 'next/link';
import { Fragment, useState } from 'react';
import { useAt } from '../../../../lib/add-file.tsx';
import { ask, Refused } from '../../../../lib/ask.ts';
import { AskJev } from '../../../../lib/ask-jev.tsx';
import { Moment } from '../../../../lib/frame.tsx';
import { useOf } from '../../../../lib/goals.tsx';
import { useHere } from '../../../../lib/inside.tsx';
import { useLive } from '../../../../lib/live.ts';
import { isAsking, LookupStatus, lookupNews, type Service } from '../../../../lib/outside.tsx';
import { useQuestion } from '../../../../lib/question.tsx';
import type { RecipeChange, RecipePage, RecipeStep } from '../../../../lib/recipe.ts';
import { FactsLook, StepLook } from '../../../../lib/recipe-look.tsx';
import { Foot, Title, useGuide } from '../../../../lib/setup.tsx';
import { many } from '../../../../lib/sources.ts';
import { ago } from '../../../../lib/time.ts';
import { Differences, noteFor, SaveVersion, Versions } from '../../../../lib/versions.tsx';

export function Screen() {
  const { me, organisation, workspace, to } = useHere();
  const guide = useGuide();
  const at = useAt();
  const say = useToast();
  const { page, setPage, problem, busy, read, doing } = useLive<RecipePage>(useOf()('recipe'));
  /** Asked about while this is what the person saw of the draft. */
  const [asking, setAsking] = useState<{ to: 'save' | 'discard'; seen: string | null }>();
  /** One step, or every fact. */
  const [look, setLook] = useState<{ step: string | null }>();
  /** Somebody wants to ask a service that nobody has connected. */
  const [missing, setMissing] = useState<Service>();
  const [adding, setAdding] = useState(false);
  const { consider, dialog: question } = useQuestion();

  if (!page) return problem ? <Message tone="bad">{problem}</Message> : <Moment />;
  const { goal, version, draft, changed, steps, behind, fresh, working, companies, jev, texts } = page;
  const seen = draft?.at ?? null;
  const looking = can(organisation.role, 'build') ? undefined : whoCan('build');
  const closed = behind ? 'The steps are not fitted to the new data map yet' : undefined;
  const why = looking ?? closed;
  /** Gives whether it was done. */
  const send = async (path: string, body: object, done?: string) => {
    let sent = false;
    await doing(path, async () => {
      try {
        await ask(`${at}/recipe/${path}`, { goal: goal.id, ...body }, me.token);
        sent = true;
        if (done) say(done);
      } catch (e) {
        if (!(e instanceof Refused)) throw e;
        say(e.message, 'bad');
      }
    });
    return sent;
  };
  const change = (what: RecipeChange) => {
    // A switch moves at once. The answer brings everything that follows from it
    if ('on' in what) setPage({ ...page, steps: steps.map((s) => (s.id === what.step ? { ...s, on: what.on } : s)) });
    return send('change', { change: what });
  };
  /** Whatever sends something out asks first. */
  const flip = (step: RecipeStep, on: boolean) => {
    const turn = async () => {
      await change({ step: step.id, on });
    };
    if (!on) return turn();
    const service = step.kind === 'companies' || step.kind === 'jev' ? step.kind : undefined;
    if (service && page[service] === 'off') return setMissing(service);
    if (service === 'companies')
      return consider({
        title: 'Send company numbers to Companies House?',
        about: `Every number in the column “${step.column}” is looked up in the UK register of companies. This covers all your ${goal.question.nouns}, past ones included, and any added later. It begins now, before the recipe is saved. Only the numbers are sent, never names or amounts. Thousands of companies can take hours, and training with this step waits until they are done.`,
        yes: 'Switch on',
        work: turn,
      });
    // Without its join a question waits, and nothing is sent for it. The join sets it going
    const asked =
      service === 'jev' ? [step] : steps.filter((s) => s.kind === 'jev' && s.on && s.without === step.title);
    if (jev === 'off' || step.without || asked.length === 0) return turn();
    consider({
      title: 'Send notes to Jev?',
      about: `Every note for which Jev has not answered ${asked.map((s) => `“${s.title}”`).join(' or ')} yet is sent to it, and so are new ones as they come. This begins now, before the recipe is saved. Each counts towards the monthly limit. Names, emails and phone numbers are masked as far as ChurnGrid recognises them. A name can still slip through.`,
      yes: 'Switch on',
      work: turn,
    });
  };
  const remove = (step: RecipeStep) =>
    consider({
      title: `Remove “${step.title}”?`,
      about: `The question leaves the draft recipe. ${STILL} The answers are kept, so asking it again later costs nothing for the same notes.`,
      yes: 'Remove',
      work: async () => {
        await change({ step: step.id, remove: true });
      },
    });
  const outside = steps.find((s) => s.kind === 'companies');
  const asks = steps.some((s) => s.kind === 'jev' && s.on && !s.without);
  const jevNews = asks ? lookupNews('jev', jev) : undefined;
  const stillAsked =
    jev !== 'off' && changed.some((d) => d.before?.startsWith('On: ') && !d.after?.startsWith('On: '))
      ? 'A question that is off or removed in this draft is still asked until the draft is saved. If the live version uses it, it is asked for as long as that version is live.'
      : '';
  const sends = [
    ...(outside?.on && companies !== 'off' && companies.problem !== 'refused'
      ? ['Company numbers are already being sent to Companies House.']
      : []),
    ...(asks && isAsking(jev) ? ['Notes are already being sent to Jev.'] : []),
    ...(stillAsked ? [stillAsked] : []),
  ];
  const suggested = noteFor(changed, 'Changed steps');
  const save = async (note: string, seen: string | null) => {
    const { number } = await ask<{ number: number }>(`${at}/recipe/save`, { goal: goal.id, note, seen }, me.token);
    say(`Recipe v${number} saved`);
  };
  const shown = look && steps.find((s) => s.id === look.step);
  return (
    <>
      <Title
        title="Recipe"
        actions={
          steps.length > 0 && (
            <>
              {(busy === 'change' || (working && !behind && !fresh)) && (
                <span className="muted small" role="status">
                  {busy === 'change' ? 'Saving…' : 'Updating…'}
                </span>
              )}
              <Button why={closed} onClick={() => setLook({ step: null })}>
                See the facts
              </Button>
              {draft && (
                <>
                  <Button
                    why={why}
                    busy={busy === 'discard'}
                    disabled={busy === 'change'}
                    onClick={() => setAsking({ to: 'discard', seen })}
                  >
                    Discard changes
                  </Button>
                  {!guide && (
                    <Button
                      kind="primary"
                      why={why}
                      disabled={busy === 'change'}
                      onClick={() => setAsking({ to: 'save', seen })}
                    >
                      Save new version
                    </Button>
                  )}
                </>
              )}
            </>
          )
        }
      >
        The steps that turn your tables into facts about each {goal.question.noun}.
        {version &&
          ` Version ${version.number}, for data map v${version.map}, saved ${ago(version.at)} by ${version.person}.`}
        {looking && ' You can look at it here, but not change it.'}
      </Title>
      {problem && <Message tone="bad">{problem}</Message>}
      {page.problem && (
        <Message
          tone="bad"
          title={steps.length > 0 ? 'The steps are not up to date.' : 'There are no steps yet.'}
          actions={
            <>
              <Link className="btn sm" href={to('map')}>
                Open the data map
              </Link>
              <Button small why={looking} busy={busy === 'update'} onClick={() => send('update', {})}>
                Try again
              </Button>
            </>
          }
        >
          {page.problem}
        </Message>
      )}
      {behind && working && (
        <Message tone="info">
          <span role="status">
            {steps.length > 0
              ? `The steps are being fitted to data map v${page.map}. What you decided about them stays.`
              : 'ChurnGrid is reading your tables to suggest the steps. This can take up to a minute.'}
          </span>
        </Message>
      )}
      {page.map === null && (
        <Card>
          <Empty
            icon={Recipe}
            title="No recipe yet"
            actions={
              <Link className="btn primary" href={to('map')}>
                Open the data map
              </Link>
            }
          >
            The steps are suggested once a data map has been saved.
          </Empty>
        </Card>
      )}
      <p className="sr" role="status">
        {stillAsked}
      </p>
      {version && draft && <Draft {...{ version, draft, changed }} sends={sends.join(' ')} />}
      <LookupStatus of="companies" state={outside?.on ? companies : undefined} />
      <LookupStatus of="jev" state={asks ? jev : undefined} />
      {GROUPS.map(({ group, title, about }) => {
        const its = steps.filter((s) => s.group === group);
        const mine = group === 'jev';
        return (
          (its.length > 0 || (mine && steps.length > 0)) && (
            <Fragment key={group}>
              {mine && jevNews && <Message tone={jevNews.tone}>{jevNews.text}</Message>}
              <Card
                title={title}
                about={
                  mine
                    ? [
                        about,
                        ...(its.length === 0 ? ['No question is asked yet.'] : []),
                        ...(texts.length === 0 ? [NO_TEXT] : []),
                      ].join(' ')
                    : about
                }
                flush
                actions={
                  mine && (
                    <Button
                      why={why ?? (texts.length === 0 ? 'There is no text to read' : undefined)}
                      onClick={() => (jev === 'off' ? setMissing('jev') : setAdding(true))}
                    >
                      Add a question
                    </Button>
                  )
                }
              >
                {its.map((s) => (
                  <Step
                    key={s.id}
                    step={s}
                    why={why}
                    closed={closed}
                    news={s.kind === 'companies' && s.on ? lookupNews('companies', companies)?.text : undefined}
                    flip={(on) => flip(s, on)}
                    show={() => setLook({ step: s.id })}
                    remove={mine ? () => remove(s) : undefined}
                  />
                ))}
              </Card>
            </Fragment>
          )
        );
      })}
      {version && !guide && (
        <Versions
          path="recipe"
          goal={goal.id}
          title="Recipe"
          latest={version.number}
          why={why}
          draft={Boolean(draft)}
          warning={({ lines }) => {
            const on = (setting: string | undefined) =>
              lines.some((l) => l.setting === setting && l.value?.startsWith('On'));
            const what = [
              ...(companies !== 'off' && on(outside?.title) ? ['company numbers to Companies House'] : []),
              ...(jev !== 'off' && lines.some((l) => l.value?.startsWith('On: '))
                ? ['notes to Jev, which counts towards the monthly limit']
                : []),
            ];
            return what.length > 0 ? `Restoring it sends ${what.join(' and ')}.` : undefined;
          }}
          restore={async (old) => {
            const { number } = await ask<{ number: number }>(
              `${at}/recipe/restore`,
              { goal: goal.id, number: old, seen },
              me.token,
            );
            say(`Recipe v${old} restored as v${number}`);
            await read();
          }}
        />
      )}
      {question}
      <Dialog
        open={missing !== undefined}
        onClose={() => setMissing(undefined)}
        title={missing === 'jev' ? 'Allow Jev first' : 'Connect Companies House first'}
        about={`${missing === 'jev' ? 'Jev reads notes outside ChurnGrid, with' : 'ChurnGrid asks with'} a key that belongs to your organisation. ${can(organisation.role, 'keys') ? 'Add it under Connections, then come back here.' : 'Owners and Admins can add it under Connections. Ask one of them.'}`}
        footer={
          <>
            <Button onClick={() => setMissing(undefined)}>Close</Button>
            {can(organisation.role, 'keys') && (
              <Link className="btn primary" href={`/w/${workspace.id}/connections`}>
                Open Connections
              </Link>
            )}
          </>
        }
      />
      {adding && (
        <AskJev
          page={page}
          token={me.token}
          onClose={() => setAdding(false)}
          add={async (add) => {
            await ask(`${at}/recipe/change`, { goal: goal.id, change: { add } }, me.token);
            say('Added to the draft recipe');
            await read();
          }}
        />
      )}
      {look?.step === null && <FactsLook page={page} onClose={() => setLook(undefined)} />}
      {shown && <StepLook page={page} step={shown} why={why} change={change} onClose={() => setLook(undefined)} />}
      <SaveVersion
        key={asking?.to === 'save' ? 'open' : 'closed'}
        open={asking?.to === 'save'}
        title={`Save recipe v${(version?.number ?? 0) + 1}`}
        first={false}
        warning={undefined}
        suggested={suggested}
        onClose={() => setAsking(undefined)}
        save={async (note) => {
          await save(note, asking?.seen ?? null);
          setAsking(undefined);
          await read();
        }}
      />
      <Dialog
        open={asking?.to === 'discard'}
        onClose={() => setAsking(undefined)}
        title={draft ? `Discard the draft by ${draft.person}?` : 'Discard the draft?'}
        about={`Every change since version ${version?.number} will be lost. This cannot be undone.`}
        footer={
          <>
            <Button onClick={() => setAsking(undefined)}>Cancel</Button>
            <Button
              kind="danger"
              onClick={() => {
                send('discard', { seen: asking?.seen ?? null }, 'Draft discarded');
                setAsking(undefined);
              }}
            >
              Discard
            </Button>
          </>
        }
      />
      <Foot
        why={
          page.map === null
            ? 'There is no data map yet'
            : behind
              ? working
                ? 'The steps are not ready yet'
                : 'The steps do not fit the data map yet'
              : undefined
        }
        wait={busy === 'change' || busy === 'discard' ? 'Saving your change' : undefined}
        save={async () => {
          if (!draft || looking) return;
          await save(suggested, seen);
          return true;
        }}
        read={read}
        lost={problem !== ''}
      />
    </>
  );
}

const GROUPS: { group: RecipeStep['group']; title: string; about: string }[] = [
  { group: 'clean', title: 'Clean', about: 'Fixes that never change what a value means.' },
  { group: 'join', title: 'Join', about: 'Brings related rows together.' },
  {
    group: 'derive',
    title: 'Work out new facts',
    about: 'Each fact is worked out as of one day, called the reference date. Nothing from that day or later is used.',
  },
  { group: 'outside', title: 'Outside data', about: 'Public facts, only if you switch them on.' },
  { group: 'jev', title: 'Read text with Jev', about: 'Turns notes and messages into facts the model can use.' },
];

const NO_TEXT = 'None of the joined tables with dates has notes or messages to read.';
const STILL =
  'If the saved recipe asks this, new notes are still sent until it is saved without the question. If the live version uses it, they are sent for as long as that version is live.';

/** What is done with every table anyway. */
const ALWAYS = ['dates', 'blanks'];

function Step({
  step,
  why,
  closed,
  news,
  flip,
  show,
  remove,
}: {
  step: RecipeStep;
  why: string | undefined;
  /** Why it cannot be looked at. */
  closed: string | undefined;
  /** How the answers from outside are coming along. */
  news: string | undefined;
  flip: (on: boolean) => void;
  show: () => void;
  /** Only for what a person has added. */
  remove: (() => void) | undefined;
}) {
  return (
    <div className={step.on && !step.without ? 'step' : 'step off'}>
      {ALWAYS.includes(step.kind) ? (
        <span className="muted small">Always</span>
      ) : (
        <Toggle hideLabel checked={step.on} why={why} onChange={flip}>
          {step.title}
        </Toggle>
      )}
      <div>
        <strong className="wrap">{step.title}</strong>
        <p className="wrap">
          {step.without && step.on && `Not used, because “${step.without}” is off. `}
          {step.why}
        </p>
        {news && <p className="wrap">{news}</p>}
      </div>
      <div className="row">
        <Button small why={closed} onClick={show}>
          Show<span className="sr"> {step.title}</span>
        </Button>
        {remove && (
          <Button small why={why} onClick={remove}>
            Remove<span className="sr"> {step.title}</span>
          </Button>
        )}
      </div>
    </div>
  );
}

function Draft({
  version,
  draft,
  changed,
  sends,
}: Pick<RecipePage, 'version' | 'draft' | 'changed'> & {
  /** What is done before it is saved. */
  sends: string;
}) {
  const guide = useGuide();
  const [open, setOpen] = useState(false);
  return (
    <>
      <Message
        tone="info"
        actions={
          <Button small aria-expanded={open} onClick={() => setOpen(!open)}>
            {open ? 'Hide' : 'See'} {many(changed.length, 'change')}
          </Button>
        }
      >
        These changes are a draft by {draft?.person}.{' '}
        {sends
          ? `No version is trained with them until they are saved. ${sends}`
          : guide
            ? 'They are saved when you continue.'
            : 'Nothing uses them until they are saved.'}
      </Message>
      {open && (
        <Card flush>
          <Differences rows={changed} before={`v${version?.number}`} after="Draft" />
        </Card>
      )}
    </>
  );
}
