'use client';
import { can, whoCan } from '@churngrid/contract';
import { Button, Card, Empty, Head, Message } from '@churngrid/ui';
import { Box, Company, Plus } from '@churngrid/ui/icons';
import Link from 'next/link';
import { Fragment, useState } from 'react';
import type { Refused } from '../../lib/ask.ts';
import { Closed, DeleteDialog } from '../../lib/closing.tsx';
import { toProvider } from '../../lib/company.ts';
import { Comparing } from '../../lib/comparing.tsx';
import { Frame, Moment } from '../../lib/frame.tsx';
import { useMe } from '../../lib/me.ts';
import { aRole, NewWorkspace, type Organisation, useOrganisations } from '../../lib/organisations.tsx';
import { day } from '../../lib/time.ts';

/** One that asks for company sign-on first says so instead. */
const waits = (o: Organisation) => o.held && !o.company;

export function Screen() {
  const { me, fault } = useMe('inside');
  const { organisations, problem, read } = useOrganisations(me);
  const [adding, setAdding] = useState<Organisation>();
  const [deleting, setDeleting] = useState<Organisation>();
  const [going, setGoing] = useState(false);
  const [refused, setRefused] = useState('');
  const enter = async () => {
    setGoing(true);
    await toProvider(me?.email ?? '').catch((e: Refused) => {
      setRefused(e.problem.errors?.[0]?.message ?? e.message);
      setGoing(false);
    });
  };
  return (
    <Frame me={me} fault={fault || problem || refused} link={['Your account', '/account']}>
      <Head title="Choose a workspace">
        A workspace keeps its own sources, questions, versions, keys and history. Nothing is shared between them.
      </Head>
      {me?.through && organisations?.[0] && (
        <Message tone="info">
          You came in through company sign-on, which opens only {organisations[0].name}. If you belong to another
          organisation, sign in to it with your password.
        </Message>
      )}
      {!organisations && !fault && !problem && <Moment />}
      {organisations?.some(waits) && <Comparing {...{ organisations, read }} />}
      {organisations?.map((o) => {
        if (waits(o)) return null;
        const add = (
          <Button
            icon={Plus}
            small
            why={
              !can(o.role, 'workspace')
                ? whoCan('workspace')
                : o.gone
                  ? 'This organisation is closed, because it is being deleted.'
                  : undefined
            }
            onClick={() => setAdding(o)}
          >
            New workspace
          </Button>
        );
        const none = o.workspaces.length === 0;
        if (o.company)
          return (
            <Card key={o.id} title={o.name} about="Asks everyone to use company sign-on">
              <div className="stack">
                <p className="muted">Your password does not open it. Go through {o.company} instead.</p>
                <div className="row">
                  <Button small icon={Company} busy={going} onClick={enter}>
                    Company sign-on
                    <span className="sr"> for {o.name}</span>
                  </Button>
                </div>
              </div>
            </Card>
          );
        return (
          <Fragment key={o.id}>
            {me && <Closed {...{ me, read }} organisation={o} />}
            <Card title={o.name} about={`You are ${aRole(o.role)} here`} actions={!none && add} flush>
              {none ? (
                <Empty
                  icon={Box}
                  title="No workspaces yet"
                  actions={
                    <>
                      {add}
                      {/* It is among the pages of a workspace otherwise */}
                      {can(o.role, 'destroy') && !o.gone && !me?.through && (
                        <Button small onClick={() => setDeleting(o)}>
                          Delete the organisation
                        </Button>
                      )}
                    </>
                  }
                >
                  Make one for whatever you want to follow on its own, such as one country or one service.
                </Empty>
              ) : (
                <ul className="list">
                  {o.workspaces.map((w) => (
                    <li key={w.id}>
                      <div className="grow">
                        <strong>{w.name}</strong>
                        {w.about && <div className="muted small">{w.about}</div>}
                        {w.gone && <div className="muted small">Closed. Will be deleted on {day(w.gone)}</div>}
                      </div>
                      <Link className="btn sm" href={`/w/${w.id}/overview`} aria-label={`Open ${w.name}`}>
                        Open
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          </Fragment>
        );
      })}
      {organisations?.length === 0 && (
        <Card>
          <Empty icon={Company} title="You do not belong to an organisation">
            You may have been removed or suspended. Ask an Owner, or whoever looks after your company’s accounts.
          </Empty>
        </Card>
      )}
      {me && deleting && (
        <DeleteDialog {...{ me, read }} organisation={deleting} open onClose={() => setDeleting(undefined)} />
      )}
      {me && <NewWorkspace me={me} organisation={adding} onClose={() => setAdding(undefined)} />}
    </Frame>
  );
}
