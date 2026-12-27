'use client';
import { can, whoCan } from '@churngrid/contract';
import { Button, Card, Empty, Head } from '@churngrid/ui';
import { Box, Company, Plus } from '@churngrid/ui/icons';
import Link from 'next/link';
import { useState } from 'react';
import { Frame, Moment } from '../../lib/frame.tsx';
import { useMe } from '../../lib/me.ts';
import { aRole, NewWorkspace, type Organisation, useOrganisations } from '../../lib/organisations.tsx';

export function Screen() {
  const { me, fault } = useMe('inside');
  const { organisations, problem } = useOrganisations(me);
  const [adding, setAdding] = useState<Organisation>();
  return (
    <Frame me={me} fault={fault || problem} link={['Your account', '/account']}>
      <Head title="Choose a workspace">
        A workspace keeps its own clients, sources, models, keys and history. Nothing is shared between them.
      </Head>
      {!organisations && !fault && !problem && <Moment />}
      {organisations?.map((o) => {
        const add = (
          <Button
            icon={Plus}
            small
            why={can(o.role, 'workspace') ? undefined : whoCan('workspace')}
            onClick={() => setAdding(o)}
          >
            New workspace
          </Button>
        );
        const none = o.workspaces.length === 0;
        return (
          <Card key={o.id} title={o.name} about={`You are ${aRole(o.role)} here`} actions={!none && add} flush>
            {none ? (
              <Empty icon={Box} title="No workspaces yet" actions={add}>
                Make one for each group of clients you want to follow on its own.
              </Empty>
            ) : (
              <div className="list">
                {o.workspaces.map((w) => (
                  <div key={w.id}>
                    <div className="grow">
                      <strong>{w.name}</strong>
                      {w.about && <div className="muted small">{w.about}</div>}
                    </div>
                    <Link className="btn sm" href={`/w/${w.id}/overview`} aria-label={`Open ${w.name}`}>
                      Open
                    </Link>
                  </div>
                ))}
              </div>
            )}
          </Card>
        );
      })}
      {organisations?.length === 0 && (
        <Card>
          <Empty icon={Company} title="You do not belong to an organisation">
            You may have been removed. Ask an Owner to invite you again.
          </Empty>
        </Card>
      )}
      {me && <NewWorkspace me={me} organisation={adding} onClose={() => setAdding(undefined)} />}
    </Frame>
  );
}
