'use client';
import {
  MAIL_GROUPS,
  type MailGroup,
  NOTICES,
  type NoticeGroup,
  type NoticeKind,
  pageAbout,
} from '@churngrid/contract';
import { Card, Menu, Message, Toggle, useToast } from '@churngrid/ui';
import {
  Bell as BellIcon,
  Branch,
  Check,
  Chip,
  Database,
  File,
  type Icon,
  Layers,
  Link,
  Pencil,
  Shield,
  Webhook,
} from '@churngrid/ui/icons';
import { usePathname, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useRef } from 'react';
import { ask, Refused } from './ask.ts';
import { Moment } from './frame.tsx';
import { useLive } from './live.ts';
import type { Me } from './me.ts';
import { type Organisation, useOrganisations } from './organisations.tsx';
import { ago } from './time.ts';

const ICONS: Record<NoticeGroup, Icon> = {
  sources: Database,
  names: Link,
  versions: Branch,
  scores: Layers,
  webhooks: Webhook,
  jev: Chip,
  privacy: Shield,
  reports: File,
};
const EVERY = 60_000;

interface Note {
  id: string;
  kind: NoticeKind;
  about: string;
  person: string;
  page: string;
  /** The question that it belongs to. */
  goal: string | null;
  at: string;
  read: boolean;
}

/** What happened in this workspace that somebody should know about, on every page of it. */
export function Bell(props: {
  me: Me;
  api: string;
  at: string;
  goal: string;
  /** Which question something is about, where it could be another. */
  nameOf: (goal: string) => string | undefined;
  /** Opens a page, once whatever is not saved on this one may go. */
  open: (address: string) => void;
}) {
  const { me, api, at, goal, open } = props;
  const query = useSearchParams().toString();
  const here = usePathname() + (query && `?${query}`);
  const toOf = useCallback((n: Note) => `${at}/${pageAbout(n.page, n.goal)}`, [at]);
  const isHere = useCallback(
    // With only one question the address does not name it
    (n: Note) => toOf(n) === here || (n.goal === goal && `${at}/${n.page}` === here),
    [toOf, at, goal, here],
  );
  const say = useToast();
  const { page, problem, read } = useLive<{ notes: Note[]; unread: number }>(`${api}/notifications`);
  const [notes, unread] = [page?.notes ?? [], page?.unread ?? 0];
  const shown = notes.filter((n) => !n.read).map((n) => n.id);
  const mark = useCallback(
    async (ids: string[]) => {
      if (ids.length === 0) return;
      try {
        await ask(`${api}/notifications/read`, { ids }, me.token);
        await read();
      } catch (e) {
        if (!(e instanceof Refused)) throw e;
        say(e.message, 'bad');
      }
    },
    [api, me.token, read, say],
  );
  // Whoever opens the page that something is about sees it there. What comes later is not on it yet, so that stays unread
  useEffect(() => {
    read().then((found) => mark(found?.notes.filter((n) => !n.read && isHere(n)).map((n) => n.id) ?? []));
  }, [isHere, read, mark]);
  useEffect(() => {
    const look = () => void (document.hidden || read());
    const again = setInterval(look, EVERY);
    document.addEventListener('visibilitychange', look);
    return () => {
      clearInterval(again);
      document.removeEventListener('visibilitychange', look);
    };
  }, [read]);
  return (
    <Menu
      button={{
        kind: 'plain',
        icon: BellIcon,
        label: unread > 0 ? `Notifications, ${unread} unread` : 'Notifications',
        dot: unread > 0,
      }}
      items={[
        { heading: 'Notifications' },
        ...(notes.length === 0 ? [{ text: problem || (page ? 'Nothing new.' : 'One moment.') }] : []),
        ...notes.map((n) => {
          const { group, title, text } = NOTICES[n.kind];
          const question = n.goal && props.nameOf(n.goal);
          return {
            id: n.id,
            label: title(n.about),
            icon: ICONS[group],
            fresh: !n.read,
            note: (
              <>
                {question && (
                  <>
                    {question}
                    <br />
                  </>
                )}
                {text(n.person)}
                <br />
                {ago(n.at)}
              </>
            ),
            onSelect: async () => {
              if (!isHere(n)) return open(toOf(n));
              // The page may still show how it was before
              await mark(n.read ? [] : [n.id]);
              window.location.reload();
            },
          };
        }),
        ...(unread > shown.length
          ? [
              {
                text: `${unread - shown.length} more ${unread - shown.length === 1 ? 'is' : 'are'} not shown. Mark these as read to see the rest.`,
              },
            ]
          : []),
        'line',
        ...(unread > 0 ? [{ label: 'Mark all as read', icon: Check, onSelect: () => mark(shown) }] : []),
        { label: 'Choose your emails', icon: Pencil, onSelect: () => open('/account#emails') },
      ]}
    />
  );
}

/** What each organisation may send to whoever is signed in. */
export function Emails({ me }: { me: Me }) {
  const { organisations, problem } = useOrganisations(me);
  const [open, shut] = [organisations?.filter((o) => !o.company) ?? [], organisations?.filter((o) => o.company) ?? []];
  const card = useRef<HTMLDivElement>(null);
  // The browser looked for it before the page had it
  useEffect(() => {
    if (window.location.hash !== '#emails') return;
    card.current?.scrollIntoView();
    card.current?.focus({ preventScroll: true });
  }, []);
  return (
    <div ref={card} id="emails" tabIndex={-1}>
      <Card
        title="Emails"
        about={`Sent to ${me.email}. Notifications that you switch off here still show under Notifications. The weekly digest only comes by email. Emails about signing in always come.`}
      >
        {me.mailRefused && (
          <Message tone="warn" title={`Emails to ${me.email} are refused`}>
            The mail server did not accept our last email to you. Ask whoever looks after your email whether the address
            still works. This notice goes away once an email is accepted.
          </Message>
        )}
        {problem && <Message tone="bad">{problem}</Message>}
        {!organisations && !problem && <Moment />}
        <div className="stack">
          {open.map((o) => (
            <Choices key={o.id} me={me} organisation={o} named={open.length > 1} />
          ))}
          {shut.map((o) => (
            <p key={o.id} className="muted">
              Go through company sign-on to choose the emails of {o.name}.
            </p>
          ))}
        </div>
      </Card>
    </div>
  );
}
function Choices({ me, organisation, named }: { me: Me; organisation: Organisation; named: boolean }) {
  const at = `/organisations/${organisation.id}/emails`;
  const say = useToast();
  const { page, problem, setPage, read } = useLive<{ emails: { group: MailGroup; on: boolean }[] }>(at);
  const choose = async (group: MailGroup, on: boolean) => {
    // Shown at once, and put back should it be refused
    setPage((p) => p && { emails: p.emails.map((e) => (e.group === group ? { group, on } : e)) });
    try {
      await ask(at, { group, on }, me.token);
      say(on ? 'You will get these emails' : 'You will not get these emails');
    } catch (e) {
      if (!(e instanceof Refused)) throw e;
      say(e.message, 'bad');
      await read();
    }
  };
  return (
    <section className="stack sm" aria-label={organisation.name}>
      {named && <h3>{organisation.name}</h3>}
      {problem && <Message tone="bad">{problem}</Message>}
      {page?.emails.length === 0 && <p className="muted">With your role there is nothing to choose here.</p>}
      {page?.emails.map(({ group, on }) => (
        <Toggle key={group} checked={on} onChange={(now) => choose(group, now)}>
          {MAIL_GROUPS[group]}
        </Toggle>
      ))}
    </section>
  );
}
