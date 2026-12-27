import { ask, Refused, sendBytes } from './ask.ts';

export interface Sending {
  sent: number;
  total: number;
  /** The connection is gone, and it carries on by itself when it is back. */
  waiting: boolean;
}
const AT_ONCE = 3;
/** For faults on our side. A lost connection is waited for as long as it takes. */
const MOST_TRIES = 8;

/** Until the time is up, the connection is back or the person gives up. */
const pause = (ms: number, signal: AbortSignal) =>
  new Promise<void>((done) => {
    const end = () => {
      clearTimeout(timer);
      removeEventListener('online', end);
      signal.removeEventListener('abort', end);
      done();
    };
    const timer = setTimeout(end, ms);
    addEventListener('online', end);
    signal.addEventListener('abort', end);
  });

/**
 * Sends a file in pieces and gives back the ID of the upload. A piece that is lost is sent again, and a file that was
 * broken off carries on where it stopped, even after the page was closed and the file chosen again.
 */
export async function sendFile(o: {
  at: string;
  token: string;
  file: File;
  signal: AbortSignal;
  onChange: (state: Sending) => void;
}): Promise<string> {
  const { at, token, file, signal } = o;
  const total = file.size;
  let sent = 0;
  let waiting = 0;
  const say = () => o.onChange({ sent, total, waiting: waiting > 0 });
  const patient = async <T>(work: () => Promise<T>): Promise<T> => {
    for (let tries = 0, faults = 0; ; tries++) {
      signal.throwIfAborted();
      try {
        const answer = await work();
        if (tries > 0) waiting--;
        say();
        return answer;
      } catch (error) {
        if (tries > 0) waiting--;
        signal.throwIfAborted();
        const status = error instanceof Refused ? error.problem.status : undefined;
        const ours = status !== undefined && (status === 429 || status >= 500);
        if (status !== 0 && !(ours && ++faults < MOST_TRIES)) {
          say();
          throw error;
        }
        waiting++;
        say();
        await pause(Math.min(15_000, 500 * 2 ** tries) * (0.75 + Math.random() / 2), signal);
      }
    }
  };
  say();
  const { id, piece, have } = await patient(() =>
    ask<{ id: string; piece: number; have: number[] }>(
      `${at}/uploads`,
      { name: file.name, size: file.size, modified: file.lastModified },
      token,
    ),
  );
  const sizeOf = (n: number) => Math.min(piece, total - n * piece);
  const left = Array.from({ length: Math.ceil(total / piece) }, (_, n) => n).filter((n) => !have.includes(n));
  sent = have.reduce((n, number) => n + sizeOf(number), 0);
  say();
  const lane = async () => {
    for (let n = left.shift(); n !== undefined; n = left.shift()) {
      const number = n;
      // Read first. A file that was moved or changed would otherwise look like a lost connection
      const bytes = await file
        .slice(number * piece, number * piece + sizeOf(number))
        .arrayBuffer()
        .catch(() => {
          throw new Refused({ status: 422, detail: 'This file was moved or changed. Choose it again.' });
        });
      await patient(() => sendBytes(`${at}/uploads/${id}/pieces/${number}`, bytes, token, signal));
      sent += sizeOf(number);
      say();
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, lane));
  await patient(() => ask(`${at}/uploads/finish`, { id }, token));
  return id;
}
