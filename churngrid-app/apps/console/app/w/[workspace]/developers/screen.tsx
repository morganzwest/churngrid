'use client';
import { can } from '@churngrid/contract';
import { Card, Empty, Head, Tabs } from '@churngrid/ui';
import { Lock } from '@churngrid/ui/icons';
import { useHere } from '../../../../lib/inside.tsx';
import { ApiKeys } from '../../../../lib/keys.tsx';
import { Webhooks } from '../../../../lib/webhooks.tsx';

export function Screen() {
  const { organisation } = useHere();
  return (
    <>
      <Head title="Developers">Use this workspace from your own systems.</Head>
      {can(organisation.role, 'keys') ? (
        <Tabs
          label="Developers"
          tabs={[
            { id: 'keys', title: 'API keys', content: <ApiKeys /> },
            { id: 'webhooks', title: 'Webhooks', content: <Webhooks /> },
          ]}
        />
      ) : (
        <Card title="API keys and webhooks" flush>
          <Empty icon={Lock} title="Ask an Owner or an Admin for a key">
            Only Owners and Admins can look after keys and webhooks. Tell them which system it is for and what it has to
            do.
          </Empty>
        </Card>
      )}
    </>
  );
}
