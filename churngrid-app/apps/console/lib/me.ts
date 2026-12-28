'use client';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { ask, type Refused } from './ask.ts';

export interface Me {
  id: string;
  name: string;
  email: string;
  next: 'set-up' | 'code' | 'ready';
  trustDays: number;
  hasPasskey: boolean;
  /** Came in through company sign-on, so only that organisation is open and nothing of their own can be changed. */
  through: boolean;
  /** The mail server refused the last email to them for good. */
  mailRefused: boolean;
  /** Goes with every change, and only fits this session. */
  token: string;
}
const [BACK, LAST] = ['churngrid-back', 'churngrid-last'];
/**
 * Where somebody was going who has to sign in first, such as from a link in an email. It ends with the tab. `company`:
 * only company sign-on opens it.
 */
export const comeBack = (company = false) => {
  const { pathname, search, hash } = window.location;
  if (pathname !== '/workspaces')
    sessionStorage.setItem(BACK, JSON.stringify({ to: pathname + search + hash, company }));
};
/** Every way of signing in ends at the workspaces. */
const goneBack = ({ id, through }: Me): string | undefined => {
  const last = sessionStorage.getItem(LAST);
  sessionStorage.setItem(LAST, id);
  const kept = window.location.pathname === '/workspaces' && sessionStorage.getItem(BACK);
  if (!kept) return;
  const { to, company } = JSON.parse(kept) as { to: string; company: boolean };
  // Where one person was is not for the next one in the same tab
  const mine = last === null || last === id;
  if (mine && company && !through) return;
  sessionStorage.removeItem(BACK);
  return mine ? to : undefined;
};
/** Who is signed in. Anybody who is not that far yet, or is further, goes to the page that comes next for them. */
export function useMe(here: 'second-step' | 'inside'): {
  me: Me | undefined;
  fault: string;
  /** After a change that began a new session, and so a new token. */
  reload: () => void;
} {
  const router = useRouter();
  const [me, setMe] = useState<Me>();
  const [fault, setFault] = useState('');
  const reload = useCallback(() => {
    ask<Me>('/me').then(
      (found) => {
        if ((found.next === 'ready') !== (here === 'inside')) {
          if (here === 'inside') comeBack();
          return router.replace(here === 'inside' ? '/second-step' : '/workspaces');
        }
        const back = here === 'inside' && goneBack(found);
        if (back) router.replace(back);
        else setMe(found);
      },
      (e: Refused) => {
        if (e.problem.status !== 401) return setFault(e.message);
        if (here === 'inside') comeBack();
        router.replace('/sign-in');
      },
    );
  }, [router, here]);
  useEffect(reload, [reload]);
  return { me, fault, reload };
}
