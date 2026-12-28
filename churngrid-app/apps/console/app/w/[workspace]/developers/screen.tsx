'use client';
import { can } from '@churngrid/contract';
import { Card, Empty, Head, Tabs } from '@churngrid/ui';
import { Lock } from '@churngrid/ui/icons';
import { Guide, TryIt } from '../../../../lib/guide.tsx';
import { useHere } from '../../../../lib/inside.tsx';
import { ApiKeys } from '../../../../lib/keys.tsx';
import { Webhooks } from '../../../../lib/webhooks.tsx';

export function Screen() {
  const { organisation } = useHere();
  const may = can(organisation.role, 'keys');
  return (
    <>
      <Head title="Developers">Use this workspace from your own systems.</Head>
      <Tabs
        label="Developers"
        tabs={[
          { id: 'keys', title: 'API keys', content: may ? <ApiKeys /> : <Locked /> },
          { id: 'guide', title: 'Guide', content: <Guide mayMakeKeys={may} /> },
          { id: 'try', title: 'Try it', content: <TryIt mayMakeKeys={may} /> },
          { id: 'webhooks', title: 'Webhooks', content: may ? <Webhooks /> : <Locked /> },
        ]}
      />
    </>
  );
}

const Locked = () => (
  <Card title="API keys and webhooks" flush>
    <Empty icon={Lock} title="Ask an Owner or an Admin">
      Only Owners and Admins can look after keys and webhooks. Tell them which system it is for and what it has to do.
    </Empty>
  </Card>
);
