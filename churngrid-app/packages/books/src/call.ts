import { type Answer, type Behalf, EgressError, type Outside } from '@churngrid/egress';
import { z } from 'zod';

/**
 * Why a service that somebody approved did not do as it was asked. `ended`: the approval was taken back or has run out. `denied`: it
 * does not let us read this. `app`: it does not accept the app of this installation. `busy`: too many calls. `away`: it
 * cannot be reached. `unclear`: it said something else than its documentation. `changed`: something was removed while we
 * read, so all of it has to be read again. `too-many`: there is more than is read in one go.
 */
export type BooksProblem = 'ended' | 'denied' | 'app' | 'busy' | 'away' | 'unclear' | 'changed' | 'too-many';
/** Says what went wrong and never what was sent or answered, which could be a token. */
export class BooksError extends Error {
  override readonly name = 'BooksError';
  readonly problem: BooksProblem;
  constructor(problem: BooksProblem) {
    super(`The approved service: ${problem}`);
    this.problem = problem;
  }
}

/** The app that whoever runs ChurnGrid has made at one service. */
export interface App {
  id: string;
  secret: string;
}
export interface Tokens {
  access: string;
  refresh: string;
  /** When the access token ends, in milliseconds. */
  until: number;
}
/** Only what can be sent back in a header. */
const token = z
  .string()
  .max(8000)
  .regex(/^[\x21-\x7e]+$/);
const Given = z.object({
  access_token: token,
  // Google leaves it out when the one from before goes on
  refresh_token: token.optional(),
  expires_in: z.number().positive(),
});
/** What a file is asked for as. Everything else is JSON. */
export const FILE = z.instanceof(Uint8Array);
/** Reads one address with a token that works, however long all of it takes. */
export type Read = <T>(url: string, shape: z.ZodType<T>, headers?: Record<string, string>) => Promise<T>;

/** One answer holds up to a thousand invoices. */
const MOST = 32 * 1024 * 1024;
/** A file is made while ChurnGrid waits for it. */
const MAKING = 2 * 60_000;
const TRIES = 8;
/** So often nobody answers before that is taken for what it is. */
const TRIES_AWAY = 4;
/** A limit for each minute is waited for, and one for each day is not. Not every service says how long. */
const PATIENCE = 90;
const USUAL = 60;

/** The two things that are ever said to such a service. Neither of them can write there (FR-139, FR-175). */
export class Line {
  readonly #outside: Pick<Outside, 'send'>;
  readonly behalf: Behalf;
  constructor(outside: Pick<Outside, 'send'>, behalf: Behalf) {
    this.#outside = outside;
    this.behalf = behalf;
  }

  /** Asks for tokens, with the app's own name and secret. Sage and Google want those in the form. */
  async tokens(url: string, app: App, form: Record<string, string>, where?: 'form'): Promise<Tokens> {
    const answer = await this.#send({
      method: 'POST',
      url,
      headers: {
        ...(where ? {} : basic(app)),
        'content-type': 'application/x-www-form-urlencoded',
        accept: 'application/json',
      },
      body: new URLSearchParams(where ? { client_id: app.id, client_secret: app.secret, ...form } : form).toString(),
    });
    if (answer.status === 200) {
      const { access_token, refresh_token = form.refresh_token, expires_in } = understood(answer, Given);
      if (!refresh_token) throw new BooksError('unclear');
      return { access: access_token, refresh: refresh_token, until: Date.now() + expires_in * 1000 };
    }
    // Anything else, such as a wrong secret of the app, is no reason to give up what a customer has approved
    if (answer.status < 500 && /"invalid_grant"/.test(answer.body)) throw new BooksError('ended');
    const problem = problemOf(answer);
    throw ['denied', 'unclear'].includes(problem.problem) ? new BooksError('app') : problem;
  }

  /**
   * Reads one address. `access` gives a token that works, and with `true` another than the one before. A job has the
   * patience to wait and try again. Everything else is done while somebody looks at a screen.
   */
  read(access: (another?: boolean) => Promise<string>, signal?: AbortSignal): Read {
    return async (url, shape, headers = {}) => {
      const patient = this.behalf.job !== null;
      let refused = false;
      let another = false;
      let [failed, waited] = [0, 0];
      for (;;) {
        signal?.throwIfAborted();
        const authorization = `Bearer ${await access(another)}`;
        another = false;
        const asked = { method: 'GET', url, headers: { accept: 'application/json', ...headers, authorization } };
        const making = (shape as z.ZodType) === FILE ? MAKING : undefined;
        const answer = await this.#send(asked, making).catch((error) => {
          if (!(error instanceof BooksError)) throw error;
          return error;
        });
        const away = answer instanceof BooksError || answer.status >= 500;
        if (away && patient && ++failed < TRIES_AWAY) {
          await pause(failed * 1000, signal);
          continue;
        }
        if (answer instanceof BooksError) throw answer;
        if (answer.status === 200) return understood(answer, shape);
        const problem = problemOf(answer);
        const daily = answer.body.includes('"dailyLimitExceeded"');
        const wait = daily ? Number.POSITIVE_INFINITY : Number(answer.headers['retry-after'] ?? USUAL);
        if (problem.problem === 'busy' && patient && ++waited < TRIES && wait <= PATIENCE) {
          await pause(Math.max(wait, 1) * 1000, signal);
          continue;
        }
        // It may have ended a moment ago, so another one is tried once
        if (answer.status === 401 && !refused) {
          refused = another = true;
          continue;
        }
        throw problem;
      }
    };
  }

  /** Gives an approval back. The only call besides `tokens` that is no question, and none of the books. */
  async end(request: { method: 'POST' | 'DELETE'; url: string; headers: Record<string, string>; body?: string }) {
    const answer = await this.#send(request);
    if (answer.status >= 300 && answer.status !== 404) throw problemOf(answer);
  }

  async #send(request: Parameters<Outside['send']>[1], wait?: number): Promise<Answer> {
    try {
      return await this.#outside.send(this.behalf, request, MOST, wait);
    } catch (error) {
      if (error instanceof EgressError) throw new BooksError(error.problem === 'answer-too-large' ? 'unclear' : 'away');
      throw error;
    }
  }
}

export const basic = ({ id, secret }: App) => ({
  authorization: `Basic ${Buffer.from(`${encodeURIComponent(id)}:${encodeURIComponent(secret)}`).toString('base64')}`,
});
const pause = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((done, stop) => {
    signal?.throwIfAborted();
    const timer = setTimeout(done, ms);
    signal?.addEventListener('abort', () => {
      clearTimeout(timer);
      stop(signal.reason);
    });
  });
const problemOf = ({ status, body }: Answer) => {
  // Google says no to many things with the same number
  const reason = status === 403 || status === 404 ? /"reason":\s*"(\w+)"/.exec(body)?.[1] : undefined;
  if (reason && /(rate|daily)LimitExceeded$/i.test(reason)) return new BooksError('busy');
  if (reason === 'exportSizeLimitExceeded') return new BooksError('too-many');
  if (reason === 'accessNotConfigured') return new BooksError('app');
  if (reason === 'notFound') return new BooksError('denied');
  if (status === 401 || status === 403) return new BooksError('denied');
  if (status === 429) return new BooksError('busy');
  return new BooksError(status >= 500 ? 'away' : 'unclear');
};
function understood<T>(answer: Answer, shape: z.ZodType<T>): T {
  try {
    const file = (shape as z.ZodType) === FILE;
    const read = shape.safeParse(file ? answer.bytes : JSON.parse(answer.body));
    if (read.success) return read.data;
  } catch {
    // It is no JSON at all
  }
  throw new BooksError('unclear');
}
