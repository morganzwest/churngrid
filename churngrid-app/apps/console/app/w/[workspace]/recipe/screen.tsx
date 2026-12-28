'use client';
import { can, whoCan } from '@churngrid/contract';
import { Button, Card, Dialog, Empty, Head, Message, Toggle, useToast } from '@churngrid/ui';
import { Recipe } from '@churngrid/ui/icons';
import Link from 'next/link';
import { useState } from 'react';
import { useAt } from '../../../../lib/add-file.tsx';
import { ask, Refused } from '../../../../lib/ask.ts';
import { LookupStatus, lookupNews } from '../../../../lib/companies.tsx';
import { Moment } from '../../../../lib/frame.tsx';
import { useHere } from '../../../../lib/inside.tsx';
import { useLive } from '../../../../lib/live.ts';
import { useQuestion } from '../../../../lib/question.tsx';
import type { RecipeChange, RecipePage, RecipeStep } from '../../../../lib/recipe.ts';
import { FactsLook, StepLook } from '../../../../lib/recipe-look.tsx';
import { many } from '../../../../lib/sources.ts';
import { ago } from '../../../../lib/time.ts';
import { Differences, noteFor, SaveVersion, Versions } from '../../../../lib/versions.tsx';

export function Screen() {
  const { me, organisation, workspace } = useHere();
  const at = useAt();
  const say = useToast();
  const { page, setPage, problem, busy, read, doing } = useLive<RecipePage>(`${at}/recipe`);
  /** Asked about while this is what the person saw of the draft. */
  const [asking, setAsking] = useState<{ to: 'save' | 'discard'; seen: string | null }>();
  /** One step, or every fact. */
  const [look, setLook] = useState<{ step: string | null }>();
  /** Somebody wants to ask Companies House, which nobody has connected. */
  const [missing, setMissing] = useState(false);
  const { consider, dialog: question } = useQuestion();

  if (!page) return problem ? <Message tone="bad">{problem}</Message> : <Moment />;
  const { goal, version, draft, changed, steps, behind, fresh, working, companies } = page;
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
  /** The only step that sends something out asks first. */
  const flip = (step: RecipeStep, on: boolean) => {
    if (step.kind !== 'companies' || !on) return change({ step: step.id, on });
    if (companies === 'off') return setMissing(true);
    consider({
      title: 'Send company numbers to Companies House?',
      about: `Every number in the column “${step.column}” is looked up in the UK register of companies: those of all your ${goal.question.nouns}, also of those that have left, and of those that come later. This begins now, before you save the recipe. Only the numbers are sent, never names or amounts. Thousands of companies take hours, and training with this step waits for them.`,
      yes: 'Switch on',
      work: async () => {
        await change({ step: step.id, on });
      },
    });
  };
  const outside = steps.find((s) => s.kind === 'companies');
  const shown = look && steps.find((s) => s.id === look.step);
  return (
    <>
      <Head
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
                  <Button
                    kind="primary"
                    why={why}
                    disabled={busy === 'change'}
                    onClick={() => setAsking({ to: 'save', seen })}
                  >
                    Save new version
                  </Button>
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
      </Head>
      {problem && <Message tone="bad">{problem}</Message>}
      {page.problem && (
        <Message
          tone="bad"
          title={steps.length > 0 ? 'The steps are not up to date.' : 'There are no steps yet.'}
          actions={
            <>
              <Link className="btn sm" href={`/w/${workspace.id}/map`}>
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
              <Link className="btn primary" href={`/w/${workspace.id}/map`}>
                Open the data map
              </Link>
            }
          >
            The steps are suggested once a data map has been saved.
          </Empty>
        </Card>
      )}
      {version && draft && (
        <Draft
          {...{ version, draft, changed }}
          sends={Boolean(outside?.on) && companies !== 'off' && companies.problem !== 'refused'}
        />
      )}
      <LookupStatus state={outside?.on ? companies : undefined} />
      {GROUPS.map(({ group, title, about }) => {
        const its = steps.filter((s) => s.group === group);
        return (
          its.length > 0 && (
            <Card key={group} title={title} about={about} flush>
              {its.map((s) => (
                <Step
                  key={s.id}
                  step={s}
                  why={why}
                  closed={closed}
                  news={s.kind === 'companies' && s.on ? lookupNews(companies)?.text : undefined}
                  flip={(on) => flip(s, on)}
                  show={() => setLook({ step: s.id })}
                />
              ))}
            </Card>
          )
        );
      })}
      {version && (
        <Versions
          path="recipe"
          goal={goal.id}
          title="Recipe"
          latest={version.number}
          why={why}
          draft={Boolean(draft)}
          warning={(old) =>
            companies !== 'off' && old.lines.some((l) => l.setting === outside?.title && l.value === 'On')
              ? 'Restoring it sends company numbers to Companies House.'
              : undefined
          }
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
        open={missing}
        onClose={() => setMissing(false)}
        title="Connect Companies House first"
        about={`ChurnGrid asks with a key that belongs to your organisation. ${can(organisation.role, 'keys') ? 'Add it under Connections, then switch this step on.' : 'Owners and Admins can add it under Connections. Ask one of them.'}`}
        footer={
          <>
            <Button onClick={() => setMissing(false)}>Close</Button>
            {can(organisation.role, 'keys') && (
              <Link className="btn primary" href={`/w/${workspace.id}/connections`}>
                Open Connections
              </Link>
            )}
          </>
        }
      />
      {look?.step === null && <FactsLook page={page} onClose={() => setLook(undefined)} />}
      {shown && <StepLook page={page} step={shown} why={why} change={change} onClose={() => setLook(undefined)} />}
      <SaveVersion
        key={asking?.to === 'save' ? 'open' : 'closed'}
        open={asking?.to === 'save'}
        title={`Save recipe v${(version?.number ?? 0) + 1}`}
        first={false}
        warning={undefined}
        suggested={noteFor(changed, 'Changed steps')}
        onClose={() => setAsking(undefined)}
        save={async (note) => {
          const { number } = await ask<{ number: number }>(
            `${at}/recipe/save`,
            { goal: goal.id, note, seen: asking?.seen ?? null },
            me.token,
          );
          setAsking(undefined);
          say(`Recipe v${number} saved`);
          await read();
        }}
      />
      <Dialog
        open={asking?.to === 'discard'}
        onClose={() => setAsking(undefined)}
        title={draft ? `Discard the draft by ${draft.person}?` : 'Discard the draft?'}
        about={`Every change since version ${version?.number} goes. This cannot be undone.`}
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

/** What is done with every table anyway. */
const ALWAYS = ['dates', 'blanks'];

function Step({
  step,
  why,
  closed,
  news,
  flip,
  show,
}: {
  step: RecipeStep;
  why: string | undefined;
  /** Why it cannot be looked at. */
  closed: string | undefined;
  /** How the answers from outside are coming along. */
  news: string | undefined;
  flip: (on: boolean) => void;
  show: () => void;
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
      <Button small why={closed} onClick={show}>
        Show<span className="sr"> {step.title}</span>
      </Button>
    </div>
  );
}

function Draft({
  version,
  draft,
  changed,
  sends,
}: Pick<RecipePage, 'version' | 'draft' | 'changed'> & {
  /** The one step that does something before it is saved. */
  sends: boolean;
}) {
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
          ? 'No version is trained with them until they are saved. Company numbers are already being sent to Companies House.'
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
