'use client';
import { Button, Logo, Message, ThemeButton } from '@churngrid/ui';
import { LogOut } from '@churngrid/ui/icons';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { type ReactNode, useState } from 'react';
import { ask, type Refused } from './ask.ts';
import type { Me } from './me.ts';

export function useSignOut(me: Me | undefined, failed: (message: string) => void) {
  const router = useRouter();
  return () =>
    ask('/auth/sign-out', {}, me?.token).then(
      () => router.push('/sign-in'),
      (e: Refused) => failed(e.message),
    );
}

/** Around the pages that belong to a person and not to a workspace. */
export function Frame(props: { me: Me | undefined; fault: string; link: [string, string]; children: ReactNode }) {
  const [problem, setProblem] = useState('');
  const signOut = useSignOut(props.me, setProblem);
  const wrong = props.fault || problem;
  return (
    <main className="page narrow">
      <div className="row apart">
        <div className="brand">
          <Logo />
          <span>ChurnGrid</span>
        </div>
        <div className="row">
          <Link className="btn plain" href={props.link[1]}>
            {props.link[0]}
          </Link>
          <ThemeButton />
          <Button kind="plain" icon={LogOut} onClick={signOut} disabled={!props.me}>
            Sign out
          </Button>
        </div>
      </div>
      {wrong && <Message tone="bad">{wrong}</Message>}
      {props.children}
    </main>
  );
}
export const Moment = () => (
  <p className="muted" role="status">
    One moment.
  </p>
);
