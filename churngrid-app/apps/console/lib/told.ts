import { useToast } from '@churngrid/ui';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ask, Refused } from './ask.ts';

/** One training, at work or ended. */
export interface Training {
  id: string;
  goal: string;
  person: string;
  mine: boolean;
  status: 'working' | 'stopping' | 'done' | 'cancelled' | 'failed';
  progress: number;
  doing: string | null;
  problem: string | null;
  version: number | null;
}

const open = (t?: Training) => t?.status === 'working' || t?.status === 'stopping';

/**
 * Tells whoever started a training that it has ended, whatever page they are on (FR-76). Gives how to look again.
 * `nameOf` says which question it was, where somebody could take it for another.
 */
export function useTold(at: string, nameOf: (goal: string) => string): () => void {
  const say = useToast();
  const [asked, setAsked] = useState(0);
  const [working, setWorking] = useState(false);
  const before = useRef<Training[]>([]);
  const latest = useRef(nameOf);
  latest.current = nameOf;
  // biome-ignore lint/correctness/useExhaustiveDependencies: `asked` makes it look again
  useEffect(() => {
    let here = true;
    const look = async () => {
      try {
        const { trainings } = await ask<{ trainings: Training[] }>(`${at}/training`);
        if (!here) return;
        const was = before.current;
        before.current = trainings;
        setWorking(trainings.some(open));
        for (const t of trainings) {
          if (!t.mine || open(t) || !open(was.find((w) => w.id === t.id))) continue;
          const of = latest.current(t.goal);
          if (t.status === 'done') say(`Version ${t.version}${of} is ready to check`);
          if (t.status === 'cancelled') say(`Training${of} cancelled. Nothing was saved.`);
          if (t.status === 'failed') say(`Training${of} did not finish. Nothing was saved.`, 'bad');
        }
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
