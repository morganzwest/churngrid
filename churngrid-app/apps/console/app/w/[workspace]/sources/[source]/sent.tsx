import { Button, Dialog, Message, useToast } from '@churngrid/ui';
import { useEffect, useRef, useState } from 'react';
import { useAt } from '../../../../../lib/add-file.tsx';
import { useAgain } from '../../../../../lib/again.tsx';
import { ask, Refused } from '../../../../../lib/ask.ts';
import { useHere } from '../../../../../lib/inside.tsx';
import { useLive } from '../../../../../lib/live.ts';
import { many, type SourceTable } from '../../../../../lib/sources.ts';

interface SentPage {
  records: number;
  /** When they were counted. */
  at: string;
  working: boolean;
  failed: boolean;
}

/** Records that another system has sent and no copy has, such as made-up ones, and a way to be rid of them (FR-184). */
export function SentAlone({ table, done }: { table: SourceTable; done: () => Promise<void> }) {
  const { me } = useHere();
  const at = `${useAt()}/privacy`;
  const say = useToast();
  const { guard, dialog } = useAgain(me);
  const { page, read } = useLive<SentPage>(`${at}/sent?table=${encodeURIComponent(table.id)}`);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const { records = 0, working = false, failed = false } = page ?? {};
  const was = useRef(working);
  useEffect(() => {
    if (was.current && !working && !failed) {
      say('Discarded');
      done();
    }
    was.current = working;
  }, [working, failed, say, done]);
  if (!page || (records === 0 && !working && !failed)) return dialog;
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
      }
    } catch (e) {
      if (!(e instanceof Refused)) throw e;
      setProblem(e.message);
    }
    setBusy(false);
  };
  return (
    <div className="stack inset">
      {failed && (
        <Message tone="bad">
          Discarding them did not finish. What is left still counts in scores{records > 0 && ', so try it again'}.
        </Message>
      )}
      {working ? (
        <p className="muted small" role="status">
          What no copy has is being discarded. Nothing else runs in this workspace meanwhile.
        </p>
      ) : (
        records > 0 && (
          <div className="row">
            <p className="muted small">
              {them} {records === 1 ? 'is' : 'are'} in no copy yet. If somebody only tried something out, you can
              discard {records === 1 ? 'it' : 'them'}.
            </p>
            <Button small onClick={() => setOpen(true)}>
              Discard {them}
            </Button>
          </div>
        )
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
          <div>
            <h3>Will be deleted</h3>
            <ul>
              <li>What was sent about them.</li>
              <li>Their scores and actions, and their lines in monthly reports. The figures beside them change too.</li>
              <li>
                Files and batches of the last week that one of them was scored in, with the results of everybody else in
                them.
              </li>
            </ul>
          </div>
          <div>
            <h3>Stays</h3>
            <ul>
              <li>Whoever is in an older copy, or in any copy with an ID that is nearly the same.</li>
              <li>What is sent from now on. Nothing is blocked, so the same IDs can be sent again.</li>
              <li>Their IDs in the audit trail.</li>
            </ul>
          </div>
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
