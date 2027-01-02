import { useToast } from '@churngrid/ui';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ask, Refused } from './ask.ts';

/** Says `text` once work has ended, for whoever waits on the page. */
export function useEnded(working: boolean, text: string | false) {
  const say = useToast();
  const was = useRef(working);
  useEffect(() => {
    if (was.current && !working && text) say(text);
    was.current = working;
  }, [working, text, say]);
}

/** The longest wait after questions that failed. */
const SLOWEST = 30_000;
/**
 * Calls it after this long, and as soon as somebody comes back to the tab, but never while the tab is hidden. It can be
 * called more than once, until what this gives is called.
 */
export function whenSeen(look: (back: boolean) => void, ms: number): () => void {
  const now = (back: boolean) => {
    if (!document.hidden) look(back);
  };
  const timer = setTimeout(now, ms, false);
  const back = () => now(true);
  document.addEventListener('visibilitychange', back);
  return () => {
    clearTimeout(timer);
    document.removeEventListener('visibilitychange', back);
  };
}

/** How soon a page is asked about again. 0 is not at all. */
function usual(page?: object): number {
  if (!page) return 0;
  if ('working' in page && page.working) return 1500;
  // Companies House can take hours, so that is asked about less often. So is work that this page only waits for
  const outside = 'companies' in page && (page.companies as { asking?: boolean } | null)?.asking;
  const others = 'others' in page && page.others === true;
  return outside || others ? 5000 : 0;
}

/**
 * A page that is read again while work goes on, and after each change that somebody makes on it. By itself it asks only
 * once the last answer is there, and less often after each that failed. `every` says how soon, if not as usual. Nothing
 * is asked while there is no `path` yet.
 */
export function useLive<T extends object>(path: string, every: (page?: T) => number = usual) {
  const [page, setPage] = useState<T>();
  const [fault, setFault] = useState<Refused>();
  const [busy, setBusy] = useState('');
  const sending = useRef(0);
  /** What was asked at this address. */
  const turns = useMemo(() => ({ path, here: true, asked: 0, shown: 0, open: 0, failed: 0, back: false }), [path]);
  /** How the last question ended, once none is open. */
  const [last, setLast] = useState({ failed: 0, back: false });
  const look = useCallback(
    async (byItself: boolean) => {
      const turn = ++turns.asked;
      turns.open += 1;
      // An answer may be slower than the next question. Only one that is older than what is shown is dropped, or one that
      // comes after somebody has left. If the tab was hidden meanwhile it is asked again, and then somebody sees the news
      const show = (say: () => void) => {
        if (!turns.here || turn < turns.shown || (byItself && document.hidden)) return;
        turns.shown = turn;
        say();
      };
      let answered = false;
      try {
        const found = await ask<T>(turns.path);
        answered = true;
        show(() => {
          setPage(found);
          setFault(undefined);
        });
        return found;
      } catch (e) {
        if (!(e instanceof Refused)) throw e;
        show(() => setFault(e));
      } finally {
        turns.open -= 1;
        turns.failed = answered ? 0 : turns.failed + 1;
        if (turns.here && turns.open === 0) {
          setLast({ failed: turns.failed, back: turns.back });
          turns.back = false;
        }
      }
    },
    [turns],
  );
  const read = useCallback(() => look(false), [look]);
  const latest = useRef(read);
  latest.current = read;
  useEffect(() => {
    turns.here = true;
    if (turns.path) read();
    return () => {
      turns.here = false;
    };
  }, [turns, read]);
  const soon = every(page);
  useEffect(() => {
    // What somebody is changing is read once that is done
    if (!soon || busy) return;
    return whenSeen(
      (back) => {
        if (turns.open === 0) look(true);
        // What is on its way may be from before the tab was hidden, so the next question follows at once
        else if (back) turns.back = true;
      },
      last.back ? 0 : Math.max(soon, Math.min(SLOWEST, soon * 2 ** last.failed)),
    );
  }, [soon, busy, last, turns, look]);

  /** Shows something before it is read. An answer that was on its way does not undo it. */
  const put = useCallback<typeof setPage>(
    (next) => {
      turns.shown = ++turns.asked;
      setPage(next);
    },
    [turns],
  );
  /** Does it and reads the page again. Busy until the last of several is there. */
  const doing = async (what: string, work?: () => Promise<void>) => {
    sending.current += 1;
    setBusy(what);
    try {
      await work?.();
      await latest.current();
    } finally {
      sending.current -= 1;
      if (sending.current === 0) setBusy('');
    }
  };
  return { page, setPage: put, problem: fault?.message ?? '', fault, busy, read, doing };
}
