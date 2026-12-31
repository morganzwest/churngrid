import { useToast } from '@churngrid/ui';
import { useCallback, useEffect, useRef, useState } from 'react';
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

/** A page that is read again while work goes on, and after each change that somebody makes on it. */
export function useLive<T extends object>(path: string) {
  const [page, setPage] = useState<T>();
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState('');
  const turns = useRef({ asked: 0, shown: 0, sending: 0 });
  const read = useCallback(async () => {
    const turn = ++turns.current.asked;
    // An answer may be slower than the next question. Only one that is older than what is shown is dropped
    const show = (say: () => void) => {
      if (turn < turns.current.shown) return;
      turns.current.shown = turn;
      say();
    };
    try {
      const found = await ask<T>(path);
      show(() => {
        setPage(found);
        setProblem('');
      });
      return found;
    } catch (e) {
      if (!(e instanceof Refused)) throw e;
      show(() => setProblem(e.message));
    }
  }, [path]);
  useEffect(() => {
    read();
  }, [read]);
  const working = Boolean(page && 'working' in page && page.working);
  // Companies House can take hours, so that is asked about less often. So is work that this page only waits for
  const outside = Boolean(page && 'companies' in page && (page.companies as { asking?: boolean } | null)?.asking);
  const others = Boolean(page && 'others' in page && page.others === true);
  const every = working ? 1500 : outside || others ? 5000 : 0;
  useEffect(() => {
    if (!every) return;
    const again = setInterval(read, every);
    return () => clearInterval(again);
  }, [every, read]);

  /** Does it and reads the page again. Busy until the last of several is there. */
  const doing = async (what: string, work?: () => Promise<void>) => {
    turns.current.sending += 1;
    setBusy(what);
    try {
      await work?.();
      await read();
    } finally {
      turns.current.sending -= 1;
      if (turns.current.sending === 0) setBusy('');
    }
  };
  return { page, setPage, problem, busy, read, doing };
}
