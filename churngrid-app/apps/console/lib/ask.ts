'use client';
import { type RefObject, useRef, useState } from 'react';

interface Problem {
  type?: string;
  status: number;
  detail: string;
  errors?: { field: string; message: string }[];
}
/** What the API refused, in words for the person. */
export class Refused extends Error {
  readonly problem: Problem;
  constructor(problem: Problem) {
    super(problem.detail);
    this.problem = problem;
  }
}

async function send(path: string, body?: object, token?: string): Promise<Response> {
  const headers = { 'content-type': 'application/json', ...(token ? { 'x-churngrid-token': token } : {}) };
  return reach(path, body ? { method: 'POST', headers, body: JSON.stringify(body) } : {});
}
async function reach(path: string, how: RequestInit): Promise<Response> {
  try {
    // biome-ignore lint/style/noRestrictedGlobals: in a browser, and only ever to our own address
    return await fetch(`/api${path}`, how);
  } catch {
    throw new Refused({ status: 0, detail: 'ChurnGrid cannot be reached. Check your connection and try again.' });
  }
}
const refused = (status: number, said?: Problem) =>
  new Refused(said?.detail ? said : { status, detail: 'Something went wrong. Try again in a minute.' });

/** The one way the console talks to the API. */
export async function ask<T = unknown>(path: string, body?: object, token?: string): Promise<T> {
  const answer = await send(path, body, token);
  const said = await answer.json().catch(() => undefined);
  if (answer.ok && said !== undefined) return said as T;
  throw refused(answer.status, said);
}

export interface Answered {
  status: number;
  ms: number;
  body: unknown;
}
/** Asks the public API as another system would: with a key, and without the cookie of whoever is signed in. */
export async function callWithKey(path: string, key: string, how: RequestInit = {}): Promise<Answered> {
  const started = Date.now();
  // biome-ignore lint/style/noRestrictedGlobals: in a browser, and only ever to our own address
  const answer = await fetch(path, {
    ...how,
    // A browser refuses to send anything else in a header, and without it the key is simply wrong
    headers: key ? { authorization: `Bearer ${key.replaceAll(/[^\x21-\x7e]/g, '')}` } : {},
    credentials: 'omit',
  }).catch(() => {
    throw new Refused({ status: 0, detail: 'ChurnGrid cannot be reached. Check your connection and try again.' });
  });
  const body = await answer.json().catch(() => {
    throw new Refused({ status: 0, detail: 'ChurnGrid did not answer properly. Try again in a minute.' });
  });
  return { status: answer.status, ms: Date.now() - started, body };
}

/** Sends one piece of a file. */
export async function sendBytes(path: string, bytes: ArrayBuffer, token: string, signal: AbortSignal): Promise<void> {
  const headers = { 'content-type': 'application/octet-stream', 'x-churngrid-token': token };
  const answer = await reach(path, { method: 'PUT', headers, body: bytes, signal });
  if (!answer.ok) throw refused(answer.status, await answer.json().catch(() => undefined));
}

/** Asks for a file and hands it to the browser to save. */
export async function save(path: string, body: object, token: string, name: string): Promise<void> {
  const answer = await send(path, body, token);
  if (!answer.ok) throw refused(answer.status, await answer.json().catch(() => undefined));
  const file = await answer.blob().catch(() => {
    throw new Refused({ status: 0, detail: 'The file stopped half way. Try again.' });
  });
  const url = URL.createObjectURL(file);
  Object.assign(document.createElement('a'), { href: url, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** Puts the focus on a control, with whatever is said beneath it in sight. */
export function goTo(control: Element | null | undefined): void {
  // The real field of a list or a day is hidden behind the one that people see
  const seen = control?.closest('.dd')?.querySelector<HTMLElement>('input:not([type=hidden]), button');
  (seen ?? (control as HTMLElement | null | undefined))?.focus();
  // Once what is said there has been drawn
  requestAnimationFrame(() => control?.closest('.f')?.scrollIntoView({ block: 'nearest' }));
}

/** After a change that took away or disabled the button that was pressed, the page itself has the focus and not nothing. */
export function keepFocus(): void {
  requestAnimationFrame(() => {
    const held = document.activeElement;
    if (held === document.body || held?.matches(':disabled'))
      document.querySelector<HTMLElement>('main h1')?.focus({ preventScroll: true });
  });
}

/** Runs one form: busy while it waits, each fault beside its field, and the focus on the first of them. */
export function useForm(form: RefObject<HTMLFormElement | null>) {
  const [busy, setBusy] = useState(false);
  const [faults, setFaults] = useState<Record<string, string>>({});
  const [message, setMessage] = useState('');
  const running = useRef(false);
  const show = (next: Record<string, string>, text = '') => {
    setFaults(next);
    setMessage(text);
    goTo([...(form.current?.elements ?? [])].find((e) => (e as HTMLInputElement).name in next));
  };
  const run = async (work: () => Promise<void>) => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    try {
      await work();
      show({});
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
      const errors = error.problem.errors ?? [];
      show(Object.fromEntries(errors.map((e) => [e.field, e.message])), errors.length ? '' : error.problem.detail);
    } finally {
      running.current = false;
      setBusy(false);
    }
  };
  /** For a form that opens again, so that it does not begin with what was wrong the last time. */
  const clear = () => show({});
  return { busy, faults, message, run, clear };
}
/** What a form holds, as text. */
export const valuesOf = (form: HTMLFormElement | null) =>
  Object.fromEntries([...new FormData(form ?? undefined)].map(([name, value]) => [name, String(value)]));
