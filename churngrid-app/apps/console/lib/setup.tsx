'use client';
import { can, type SetupStep, whoCan } from '@churngrid/contract';
import { Button, Head, Message } from '@churngrid/ui';
import { type ComponentProps, createContext, type ReactNode, useContext, useState } from 'react';
import { keepFocus, Refused } from './ask.ts';
import { useHere } from './here.tsx';

/** What each step is called, what it asks, and what somebody does there. */
export const STEPS: Record<SetupStep, { title: string; asks: string; how: (nouns: string) => string }> = {
  purpose: {
    title: 'Purpose',
    asks: 'What do you want to know?',
    how: () => 'Choose what comes closest, then change the words until they are yours.',
  },
  connect: {
    title: 'Connect',
    asks: 'Where is the data?',
    how: (nouns) =>
      `Add every table that says something about your ${nouns}, such as invoices or support tickets. All questions in this workspace share them.`,
  },
  map: {
    title: 'Map',
    asks: 'What do the columns mean?',
    how: () => 'Check what is suggested, and change what is wrong.',
  },
  prepare: {
    title: 'Prepare',
    asks: 'What should be cleaned and worked out?',
    how: () => 'These steps are suggested from your tables. You can go on without changing anything.',
  },
  check: {
    title: 'Check',
    asks: 'Is the data good enough?',
    how: () => 'Whatever would make the result misleading has to be settled first.',
  },
  train: {
    title: 'Train',
    asks: 'Learn from the past',
    how: () => 'ChurnGrid compares a few methods and keeps the best. You can leave the choices as they are.',
  },
  result: {
    title: 'Result',
    asks: 'Is it worth using?',
    how: () => 'This is how the newest version did in its test. It scores nobody until it is live.',
  },
};

interface Guide {
  step: SetupStep;
  /** Nobody has gone on from here yet. */
  last: boolean;
  /** Goes on, and keeps how far somebody has come. */
  next: () => Promise<void>;
  /** The way back to the step before. */
  back: ReactNode;
}
export const GuideContext = createContext<Guide | undefined>(undefined);
/** The step of the setup guide that a page is shown as, if it is (FR-31). The same page stands in the navigation. */
export const useGuide = () => useContext(GuideContext);

/** The title of a page. As a step of the guide it has the title of the guide, and keeps what can be done with it. */
export function Title(props: ComponentProps<typeof Head>) {
  if (!useGuide()) return <Head {...props} />;
  return props.actions ? <div className="row end">{props.actions}</div> : null;
}

/** The end of a step in the guide, and nothing on the page by itself. */
export function Foot(props: {
  /** Why somebody cannot go on yet. */
  why?: string | undefined;
  /** Something is still on its way, and going on would leave it behind. This holds on a step that is done, too. */
  wait?: string | undefined;
  /** What has to be done before that. False when somebody has to put something right first, and true once it is saved. */
  save?: (() => Promise<boolean | undefined>) | undefined;
  /** The page after that. Without it, saving again would begin from what was there before. */
  read?: () => Promise<object | undefined>;
  /** It could not be read the last time, so what is on it may be old. */
  lost?: boolean;
  /** The form that saves it, which goes on by itself. */
  form?: { id: string; busy: boolean } | undefined;
}) {
  const guide = useGuide();
  const { organisation } = useHere();
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState('');
  const [unread, setUnread] = useState(false);
  if (!guide) return null;
  const { save, read, form } = props;
  const stale = unread || Boolean(props.lost);
  // Others can look at every step that somebody has come to
  const first = can(organisation.role, 'build') ? props.why : whoCan('build');
  const why = props.wait ?? (guide.last ? first : undefined);
  const go = async () => {
    setBusy(true);
    setRefused('');
    try {
      const saved = stale || (await save?.());
      if (saved === false) return;
      if (saved && read) {
        const fresh = await read();
        setUnread(!fresh);
        if (!fresh) return setRefused('What you did is saved, but the page could not be read again.');
        // Something may have been changed meanwhile, so whoever sees the page goes on
        if (stale) return;
      }
      await guide.next();
    } catch (e) {
      if (!(e instanceof Refused)) throw e;
      setRefused(e.message);
    } finally {
      setBusy(false);
      keepFocus();
    }
  };
  return (
    <div className="wizfoot">
      {refused && <Message tone="bad">{refused}</Message>}
      {guide.back}
      <div className="row">
        <span className="muted small" role="status">
          {why ?? <span className="sr">You can continue now.</span>}
        </span>
        {form ? (
          <Button kind="primary" type="submit" form={form.id} busy={form.busy} why={why}>
            Continue
          </Button>
        ) : (
          <Button {...(!why && { kind: 'primary' as const })} busy={busy} why={why} onClick={go}>
            {stale ? 'Read it again' : 'Continue'}
          </Button>
        )}
      </div>
    </div>
  );
}
