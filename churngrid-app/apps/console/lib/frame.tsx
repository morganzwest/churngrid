'use client';
import { Button, Logo, Message, ThemeButton } from '@churngrid/ui';
import { LogOut } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { type ReactNode, useState } from 'react';
import { ask, type Refused } from './ask.ts';
import type { Me } from './me.ts';

/** Around the pages that belong to a person and not to a workspace. */
export function Frame(props: { me: Me | undefined; fault: string; link: [string, string]; children: ReactNode }) {
  const router = useRouter();
  const [problem, setProblem] = useState('');
  const signOut = () =>
    ask('/auth/sign-out', {}, props.me?.token).then(
      () => router.push('/sign-in'),
      (e: Refused) => setProblem(e.message),
    );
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
