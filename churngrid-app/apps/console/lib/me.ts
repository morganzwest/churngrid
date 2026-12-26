'use client';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { ask, type Refused } from './ask.ts';

export interface Me {
  name: string;
  email: string;
  next: 'set-up' | 'code' | 'ready';
  trustDays: number;
  /** Goes with every change, and only fits this session. */
  token: string;
}
/** Who is signed in. Anybody who is not that far yet, or is further, goes to the page that comes next for them. */
export function useMe(here: 'second-step' | 'inside'): { me: Me | undefined; fault: string } {
  const router = useRouter();
  const [me, setMe] = useState<Me>();
  const [fault, setFault] = useState('');
  useEffect(() => {
    ask<Me>('/me').then(
      (found) => {
        if ((found.next === 'ready') === (here === 'inside')) setMe(found);
        else router.replace(here === 'inside' ? '/second-step' : '/workspaces');
      },
      (e: Refused) => (e.problem.status === 401 ? router.replace('/sign-in') : setFault(e.message)),
    );
  }, [router, here]);
  return { me, fault };
}
