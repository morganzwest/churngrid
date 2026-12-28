'use client';
import { Button, Dialog, useToast } from '@churngrid/ui';
import { useState } from 'react';
import { useAgain } from './again.tsx';
import { ask, type Refused } from './ask.ts';
import { useHere } from './inside.tsx';

/** Something to confirm first, because it shuts somebody out or cannot be taken back. */
export interface Question {
  title: string;
  about: string;
  yes: string;
  /** Set when nothing is lost by it, so that it is not shown as a danger. */
  gives?: boolean;
  work: () => void;
}

/** How the pages about people make a change: ask what has to be asked, do it, say how it went, and read again. */
export function useChanges(at: string, read: () => Promise<unknown>) {
  const { me } = useHere();
  const say = useToast();
  const [question, setQuestion] = useState<Question>();
  const { guard, dialog } = useAgain(me);
  const change = async (
    path: string,
    body: object,
    done: string,
    wrong: (why: string) => void = (why) => say(why, 'bad'),
  ) => {
    try {
      if (!(await guard(() => ask(`${at}${path}`, body, me.token)))) return false;
      say(done);
      return true;
    } catch (e) {
      wrong((e as Refused).problem.errors?.[0]?.message ?? (e as Refused).message);
      return false;
    } finally {
      await read();
    }
  };
  const dialogs = (
    <>
      <Dialog
        open={Boolean(question)}
        onClose={() => setQuestion(undefined)}
        title={question?.title ?? ''}
        about={question?.about}
        footer={
          <>
            <Button onClick={() => setQuestion(undefined)}>Cancel</Button>
            <Button
              kind={question?.gives ? 'primary' : 'danger'}
              onClick={() => {
                question?.work();
                setQuestion(undefined);
              }}
            >
              {question?.yes}
            </Button>
          </>
        }
      />
      {dialog}
    </>
  );
  return { change, guard, confirm: setQuestion, dialogs };
}
