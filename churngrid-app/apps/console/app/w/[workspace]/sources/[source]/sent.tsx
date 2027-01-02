import { Button, Dialog, Message, useToast } from '@churngrid/ui';
import { useEffect, useRef, useState } from 'react';
import { useAt } from '../../../../../lib/add-file.tsx';
import { useAgain } from '../../../../../lib/again.tsx';
import { ask, Refused } from '../../../../../lib/ask.ts';
import { useHere } from '../../../../../lib/inside.tsx';
import { useLive } from '../../../../../lib/live.ts';
import { many, number, type SourceTable } from '../../../../../lib/sources.ts';
import { moment } from '../../../../../lib/time.ts';

interface SentPage {
  records: number;
  /** The IDs of the first of them. */
  first: string[];
  /** When they were counted. */
  at: string;
  working: boolean;
  doing: string | null;
  /** The last try did not finish, and some are left. */
  failed: boolean;
}

/** Records that another system has sent and no copy has, such as made-up ones, and a way to be rid of them (FR-184). */
export function SentAlone({ table, done }: { table: SourceTable; done: () => Promise<unknown> }) {
  const { me } = useHere();
  const at = `${useAt()}/privacy`;
  const say = useToast();
  const { guard, dialog } = useAgain(me);
  const { page, problem: unread, read } = useLive<SentPage>(`${at}/sent?table=${encodeURIComponent(table.id)}`);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const status = useRef<HTMLDivElement>(null);
  const { records = 0, first = [], working = false, failed = false } = page ?? {};
  const was = useRef(working);
  useEffect(() => {
    if (was.current && !working && !failed) {
      const [stay, they] = records === 1 ? ['stays', 'it was'] : ['stay', 'they were'];
      say(
        records > 0
          ? `Finished. ${many(records, 'record')} ${stay}, because an older copy has ${records === 1 ? 'it' : 'them'} or ${they} sent later.`
          : 'Discarded',
      );
      done();
    }
    was.current = working;
  }, [working, failed, records, say, done]);
  if (!page)
    return (
      unread && (
        <div className="inset">
          <Message tone="bad">
            ChurnGrid could not count the records that are not in the newest copy. Load the page again.
          </Message>
        </div>
      )
    );
  const them = many(records, 'record');
  const close = () => {
    setOpen(false);
    setProblem('');
  };
  const discard = async () => {
    setBusy(true);
    try {
      if (await guard(() => ask(`${at}/discard`, { table: table.id, at: page.at }, me.token))) {
        close();
        await read();
        // The button that was pressed has gone
        status.current?.focus();
      }
    } catch (e) {
      if (!(e instanceof Refused)) throw e;
      setProblem(e.message);
    }
    setBusy(false);
  };
  const some = records > 0 && !working;
  return (
    <div className={some || working ? 'stack inset' : undefined}>
      {failed && (
        <Message tone="bad">
          The last try to discard records did not finish. Some of their scores may be gone already. You can try again.
        </Message>
      )}
      <div role="status" tabIndex={-1} ref={status} className={working ? 'muted small' : 'sr'}>
        {working &&
          `The records are being discarded. ${page.doing ?? 'It waits until other work here has finished'}. Nothing else runs in this workspace meanwhile.`}
      </div>
      {some && (
        <div className="row">
          <p className="muted small">
            {them} that another system sent {records === 1 ? 'is' : 'are'} not in the newest copy. If somebody only
            tried something out, you can discard {records === 1 ? 'it' : 'them'}.
          </p>
          <Button small onClick={() => setOpen(true)}>
            Discard {them}
          </Button>
        </div>
      )}
      <Dialog
        open={open}
        onClose={busy ? undefined : close}
        title={`Discard ${them}?`}
        about={`Sent by another system to ${table.label}, and not in its newest copy. This cannot be undone.`}
        footer={
          <>
            <Button disabled={busy} onClick={close}>
              Cancel
            </Button>
            <Button kind="danger" busy={busy} onClick={discard}>
              Discard
            </Button>
          </>
        }
      >
        <div className="stack">
          {problem && <Message tone="bad">{problem}</Message>}
          <Message tone="warn" title="Is nobody here real?">
            New {records === 1 ? 'ones' : 'records'} that your source does not have yet count too.{' '}
            {records === 1 ? 'This is' : 'These are'} <span className="wrap">{first.join(', ')}</span>
            {records > first.length && ` and ${number(records - first.length)} more`}.
          </Message>
          <div>
            <h3>Will be deleted</h3>
            <ul>
              <li>What was sent.</li>
              <li>
                Scores, actions, answers to HubSpot and lines in monthly reports. The figures beside those lines change
                too.
              </li>
              <li>
                Files and batches of the last week with {records === 1 ? 'this record' : 'any of these records'} in
                them, with everybody else’s results.
              </li>
            </ul>
          </div>
          <div>
            <h3>Stays</h3>
            <ul>
              <li>Whoever is in an older copy, or in any copy with an ID that is nearly the same.</li>
              <li>Whoever was sent again after {moment(page.at)}, when these were counted.</li>
              <li>The IDs, in the audit trail.</li>
            </ul>
          </div>
          <p>Nothing is blocked, so the same IDs can be sent again.</p>
          <p className="hint">
            This can take a few minutes, and nothing else runs in this workspace meanwhile. Nobody can stop it once it
            has begun.
          </p>
        </div>
      </Dialog>
      {dialog}
    </div>
  );
}
