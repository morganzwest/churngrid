'use client';
import { Card, Empty, Head } from '@churngrid/ui';
import { Box, Building2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { ask, type Refused } from '../../lib/ask.ts';
import { Frame, Moment } from '../../lib/frame.tsx';
import { useMe } from '../../lib/me.ts';

interface Organisation {
  id: string;
  name: string;
  role: string;
}
/** T1.4 fills this with workspaces. For now it shows that somebody is really signed in, and where they belong. */
export function Screen() {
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
  return (
    <Frame me={me} fault={fault || problem} link={['Your account', '/account']}>
      <Head title="Choose a workspace">
        A workspace keeps its own clients, sources, models, keys and history. Nothing is shared between them.
      </Head>
      {!mine && !fault && !problem && <Moment />}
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
    </Frame>
  );
}
