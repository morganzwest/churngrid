import { useToast } from '@churngrid/ui';
import { useEffect, useRef } from 'react';
import { useLive } from './live.ts';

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
  const { page, read } = useLive<{ trainings: Training[] }>(`${at}/training`, (p) =>
    p?.trainings.some(open) ? 3000 : 0,
  );
  const trainings = page?.trainings;
  const before = useRef<Training[]>([]);
  const latest = useRef(nameOf);
  latest.current = nameOf;
  useEffect(() => {
    if (!trainings) return;
    const was = before.current;
    before.current = trainings;
    for (const t of trainings) {
      if (!t.mine || open(t) || !open(was.find((w) => w.id === t.id))) continue;
      const of = latest.current(t.goal);
      if (t.status === 'done') say(`Version ${t.version}${of} is ready to check`);
      if (t.status === 'cancelled') say(`Training${of} cancelled. Nothing was saved.`);
      if (t.status === 'failed') say(`Training${of} did not finish. Nothing was saved.`, 'bad');
    }
  }, [trainings, say]);
  return read;
}
