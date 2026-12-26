'use client';
import { Button, Card, Empty, Head, Logo, Message, ThemeButton } from '@churngrid/ui';
import { Box, Building2, LogOut } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { ask, type Refused } from '../../lib/ask.ts';
import { useMe } from '../../lib/me.ts';

interface Organisation {
  id: string;
  name: string;
  role: string;
}
/** T1.4 fills this with workspaces. For now it shows that somebody is really signed in, and where they belong. */
export function Screen() {
  const router = useRouter();
  const { me, fault } = useMe('inside');
  const [mine, setMine] = useState<Organisation[]>();
  const [problem, setProblem] = useState('');
  useEffect(() => {
    if (!me) return;
    ask<{ organisations: Organisation[] }>('/organisations').then(
      (a) => setMine(a.organisations),
      (e: Refused) => setProblem(e.message),
    );
  }, [me]);
  const signOut = () =>
    ask('/auth/sign-out', {}, me?.token).then(
      () => router.push('/sign-in'),
      (e: Refused) => setProblem(e.message),
    );
  const wrong = fault || problem;
  return (
    <main className="page narrow">
      <div className="row apart">
        <div className="brand">
          <Logo />
          <span>ChurnGrid</span>
        </div>
        <div className="row">
          <ThemeButton />
          <Button kind="plain" icon={LogOut} onClick={signOut} disabled={!me}>
            Sign out
          </Button>
        </div>
      </div>
      <Head title="Choose a workspace">
        A workspace keeps its own clients, sources, models, keys and history. Nothing is shared between them.
      </Head>
      {wrong && <Message tone="bad">{wrong}</Message>}
      {!mine && !wrong && (
        <p className="muted" role="status">
          One moment.
        </p>
      )}
      {mine?.map((o) => (
        <Card key={o.id} title={o.name} about={`You are ${/^[ao]/.test(o.role) ? 'an' : 'a'} ${o.role} here`}>
          <Empty icon={Box} title="No workspaces yet">
            Making one has not been built yet. It is the next part of ChurnGrid to be made.
          </Empty>
        </Card>
      ))}
      {mine?.length === 0 && (
        <Card>
          <Empty icon={Building2} title="You do not belong to an organisation">
            You may have been removed. Ask an owner to invite you again.
          </Empty>
        </Card>
      )}
    </main>
  );
}
