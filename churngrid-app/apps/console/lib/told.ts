import { useToast } from '@churngrid/ui';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ask, Refused } from './ask.ts';

/** One training, at work or ended. */
export interface Training {
  id: string;
  person: string;
  mine: boolean;
  status: 'working' | 'stopping' | 'done' | 'cancelled' | 'failed';
  progress: number;
  doing: string | null;
  problem: string | null;
  version: number | null;
}

const open = (t: Training | null) => t?.status === 'working' || t?.status === 'stopping';

/** Tells whoever started a training that it has ended, whatever page they are on (FR-76). Gives how to look again. */
export function useTold(at: string | undefined): () => void {
  const say = useToast();
  const [asked, setAsked] = useState(0);
  const [last, setLast] = useState<Training | null>(null);
  const before = useRef<Training | null>(null);
  const working = open(last);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `asked` makes it look again
  useEffect(() => {
    if (!at) return;
    let here = true;
    const look = async () => {
      try {
        const { training } = await ask<{ training: Training | null }>(`${at}/training`);
        if (!here) return;
        const was = before.current;
        before.current = training;
        setLast(training);
        if (!training?.mine || was?.id !== training.id || !open(was) || open(training)) return;
        if (training.status === 'done') say(`Version ${training.version} is ready to check`);
        if (training.status === 'cancelled') say('Training cancelled. Nothing was saved.');
        if (training.status === 'failed') say('Training did not finish. Nothing was saved.', 'bad');
      } catch (e) {
        // It is asked again soon, and every page says itself that ChurnGrid cannot be reached
        if (!(e instanceof Refused)) throw e;
      }
    };
    look();
    const again = working ? setInterval(look, 3000) : undefined;
    return () => {
      here = false;
      clearInterval(again);
    };
  }, [at, asked, working, say]);
  return useCallback(() => setAsked((n) => n + 1), []);
}
