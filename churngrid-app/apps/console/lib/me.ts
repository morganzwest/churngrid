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
  /** Goes with every change, and only fits this session. */
  token: string;
}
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
        if ((found.next === 'ready') === (here === 'inside')) setMe(found);
        else router.replace(here === 'inside' ? '/second-step' : '/workspaces');
      },
      (e: Refused) => (e.problem.status === 401 ? router.replace('/sign-in') : setFault(e.message)),
    );
  }, [router, here]);
  useEffect(reload, [reload]);
  return { me, fault, reload };
}
