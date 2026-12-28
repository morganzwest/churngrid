'use client';
import { Button, Dialog, Message } from '@churngrid/ui';
import { useState } from 'react';
import type { Refused } from './ask.ts';

export interface Question {
  title: string;
  about: string;
  yes: string;
  danger?: boolean;
  work: () => Promise<void>;
}
/** Asks before something that cannot be undone, and stays until it is done or has been refused. */
export function useQuestion() {
  const [question, setQuestion] = useState<Question>();
  const [failed, setFailed] = useState('');
  const [busy, setBusy] = useState(false);
  const consider = (next?: Question) => {
    setQuestion(next);
    setFailed('');
  };
  const answer = async () => {
    setBusy(true);
    setFailed('');
    try {
      await question?.work();
      consider();
    } catch (e) {
      // Somebody who stops something has to know that it has not stopped
      setFailed((e as Refused).message);
    }
    setBusy(false);
  };
  const dialog = (
    <Dialog
      open={Boolean(question)}
      onClose={busy ? undefined : () => consider()}
      title={question?.title ?? ''}
      about={question?.about}
      footer={
        <>
          <Button disabled={busy} onClick={() => consider()}>
            Cancel
          </Button>
          <Button kind={question?.danger ? 'danger' : 'primary'} busy={busy} onClick={answer}>
            {question?.yes}
          </Button>
        </>
      }
    >
      {failed && <Message tone="bad">{failed}</Message>}
    </Dialog>
  );
  return { consider, dialog };
}
