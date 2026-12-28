'use client';
import { ask, Refused } from './ask.ts';

/** Between the page that waits and the window that comes back from the provider. */
const CHANNEL = 'churngrid-sign-on';
/** The API gives up on an answer after ten minutes. */
const WAIT = 10 * 60_000;
export type Trip = 'test' | 'again';
interface Back {
  kind: string;
  outcome: string;
}

/** Leaves for the identity provider, which sends the person back to their workspaces. */
export async function toProvider(email: string): Promise<void> {
  const { address } = await ask<{ address: string }>('/auth/sign-on', { email });
  location.assign(address);
  // The next page takes a moment, and until then the button stays busy
  await new Promise(() => {});
}

/**
 * Goes to the provider in a window of its own, so that nothing on this page is lost, and gives the word that it came
 * back with. The window opens before anything is asked, because a browser only allows that right after a click.
 */
export async function throughProvider(kind: Trip, path: string, token: string, signal?: AbortSignal): Promise<string> {
  const other = window.open('', '_blank', 'popup,width=560,height=720');
  if (!other)
    throw new Refused({
      status: 0,
      detail: 'Your browser blocked the window. Allow it for ChurnGrid, then try again.',
    });
  try {
    const { address } = await ask<{ address: string }>(path, {}, token);
    const channel = new BroadcastChannel(CHANNEL);
    const back = new Promise<string>((done) => {
      channel.onmessage = ({ data }: MessageEvent<Back>) => data.kind === kind && done(data.outcome);
      signal?.addEventListener('abort', () => done('stopped'));
      setTimeout(done, WAIT, 'old');
    });
    other.location.href = address;
    return await back.finally(() => channel.close());
  } catch (error) {
    other.close();
    throw error;
  }
}
/** Said by the window that came back. */
export function tell(back: Back): void {
  const channel = new BroadcastChannel(CHANNEL);
  channel.postMessage(back);
  channel.close();
}
