'use client';
import { can } from '@churngrid/contract';
import { Card, Empty, Head } from '@churngrid/ui';
import { Lock } from '@churngrid/ui/icons';
import { useHere } from '../../../../lib/inside.tsx';
import { ApiKeys } from '../../../../lib/keys.tsx';

export function Screen() {
  const { organisation } = useHere();
  return (
    <>
      <Head title="Developers">Use this workspace from your own systems.</Head>
      {can(organisation.role, 'keys') ? (
        <ApiKeys />
      ) : (
        <Card title="API keys" flush>
          <Empty icon={Lock} title="Ask an Owner or an Admin for a key">
            Only Owners and Admins can see and create keys. Tell them which system it is for and what it has to do.
          </Empty>
        </Card>
      )}
    </>
  );
}
