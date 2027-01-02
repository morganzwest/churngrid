'use client';
import { type CameBackItem, can } from '@churngrid/contract';
import { Badge, Button, Card, Message, Table, useToast } from '@churngrid/ui';
import { useState } from 'react';
import { useAgain } from './again.tsx';
import { ask, Refused } from './ask.ts';
import { useHere } from './inside.tsx';
import { useLive } from './live.ts';

const WHAT: Record<CameBackItem['what'], string> = {
  removed: 'Removed',
  suspended: 'Suspended',
  revoked: 'Revoked',
  replaced: 'Replaced',
  'no-question': 'Erased',
  lost: 'Not known',
};
/** What a person does about one by itself. */
const DECIDE: Record<CameBackItem['kind'], { does: string; said: string }> = {
  member: { does: 'Let in again', said: 'They can sign in again' },
  key: { does: 'Open again', said: 'The key works again' },
  token: { does: 'Open again', said: 'The token works again' },
  erasure: { does: 'It is done', said: 'Taken off the list' },
  notes: { does: 'It is checked', said: 'Taken off the list' },
};
/** What only somebody can do who reads it first. */
const byHand = ({ kind }: CameBackItem) => kind === 'erasure' || kind === 'notes';
const keyOf = ({ kind, id }: CameBackItem) => `${kind} ${id}`;

/** What a restore has brought back (issue 3). Nothing when an Owner has decided about all of it. */
export function CameBack() {
  const { me, organisation, read: readAll } = useHere();
  if (!organisation.back || !can(organisation.role, 'installation')) return null;
  return <List {...{ me, organisation: organisation.id, readAll }} />;
}

type Here = ReturnType<typeof useHere>;
function List({ me, organisation, readAll }: { me: Here['me']; organisation: string; readAll: Here['read'] }) {
  const at = `/organisations/${organisation}/came-back`;
  const { page, problem, busy, doing } = useLive<{ found: CameBackItem[] }>(at);
  const { guard, dialog } = useAgain(me);
  const say = useToast();
  const [wrong, setWrong] = useState('');
  const change = (what: string, work: () => Promise<string>) =>
    doing(what, async () => {
      setWrong('');
      try {
        const said = await guard(work);
        if (said) say(said);
      } catch (e) {
        if (!(e instanceof Refused)) throw e;
        setWrong(e.message);
      }
      await readAll();
    });
  const all = () =>
    change('all', async () => {
      const { left } = await ask<{ left: number }>(`${at}/apply`, {}, me.token);
      return left > 0 ? `Done, and ${left} could not be shut out` : 'They stay out';
    });
  const one = (item: CameBackItem) =>
    change(keyOf(item), async () => {
      const { kind, id } = item;
      await ask(`${at}/decide`, { kind, id, back: !byHand(item) }, me.token);
      return DECIDE[kind].said;
    });
  const found = page?.found ?? [];
  return (
    <>
      <Card
        title="Came back with the restore"
        about="ChurnGrid went back to an earlier backup. These had been removed, suspended or revoked after it was made. None of them gets in until you decide."
        actions={
          found.some((item) => !byHand(item)) && (
            <Button kind="primary" busy={busy === 'all'} disabled={busy !== ''} onClick={all}>
              Keep all of them out
            </Button>
          )
        }
        flush={found.length > 0}
      >
        {(problem || wrong) && <Message tone="bad">{wrong || problem}</Message>}
        {found.length > 0 && (
          <Table
            label="What came back"
            rows={found}
            rowKey={keyOf}
            columns={[
              {
                title: 'What',
                wide: true,
                cell: (item) => (
                  <>
                    <strong>{item.name}</strong>
                    <div className="muted small">
                      {[item.more, item.workspace].filter(Boolean).join(', ')}
                      <Explain item={item} />
                    </div>
                  </>
                ),
              },
              {
                title: 'Before the restore',
                cell: (item) => (
                  <>
                    <Badge tone={item.open ? 'bad' : 'info'}>{WHAT[item.what]}</Badge>
                    {item.open && <div className="small">Still gets in, because this Owner has to stay.</div>}
                  </>
                ),
              },
              {
                title: 'Decide',
                cell: (item) => (
                  <Button small busy={busy === keyOf(item)} disabled={busy !== ''} onClick={() => one(item)}>
                    {DECIDE[item.kind].does}
                    <span className="sr"> ({item.name})</span>
                  </Button>
                ),
              },
            ]}
          />
        )}
      </Card>
      {dialog}
    </>
  );
}

function Explain({ item: { kind, erase } }: { item: CameBackItem }) {
  if (kind === 'notes')
    return (
      <>
        Some of what had happened since the backup could not be read. Check by hand who was erased, removed or shut out
        since, and then press the button. “After a restore” in docs/RUNNING.md has the steps.
      </>
    );
  if (!erase) return null;
  const { record, same, table, column } = erase;
  return (
    <>
      . Its question is not there any more, so this has to be erased again by hand: {[record, ...same].join(', ')}
      {table && column && ` in the column ${column} of ${table}`}. Make the question again, and then erase it under
      Privacy.
    </>
  );
}
