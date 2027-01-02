import { request as httpRequest, type IncomingMessage, validateHeaderValue } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { isIP, type Socket } from 'node:net';
import { connect as tlsConnect } from 'node:tls';
import type { PassageClaims } from '@churngrid/contract';
import type { TokenMaker } from '@churngrid/tokens';
import { LONGER_THAN_THE_GUARD, type Refusal, TEXTS } from './guard.ts';

export type EgressProblem =
  | Refusal
  | 'guard-unreachable'
  | 'address-not-valid'
  | 'would-write'
  | 'redirect-refused'
  | 'answer-too-large'
  | 'certificate-refused';
/** Names what went wrong and never what was sent or answered. */
export class EgressError extends Error {
  override readonly name = 'EgressError';
  readonly problem: EgressProblem;
  /** Whether the other side can have heard something all the same. */
  readonly sent: boolean;
  constructor(problem: EgressProblem, sent = false) {
    super(`The connection was not made: ${problem}`);
    this.problem = problem;
    this.sent = sent;
  }
}

/** On whose behalf. Null when the installation itself connects. */
export type Behalf = Pick<PassageClaims, 'org' | 'job'>;
export interface Outgoing {
  method?: string;
  url: string;
  headers?: Record<string, string>;
  body?: string | Uint8Array;
}
export interface Answer {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
  /** The same as it came, for what is no text. */
  bytes: Buffer;
}

/** What a link to a file gave (FR-179). */
export interface Download {
  status: number;
  headers: Answer['headers'];
  body: AsyncIterable<Buffer>;
}
const DOWNLOAD = {
  ...{ redirects: 5, most: 200 * 1024 * 1024, whole: 10 * 60_000 },
  /** In bytes for each millisecond, after a while. One that sends a little now and then would hold up everybody else. */
  slowest: 20,
};

/**
 * Somebody's books and sheets are only ever read, whatever an approval would allow (FR-139, FR-178). The guard cannot
 * see inside a connection, so this is where a call that would write is stopped, whoever wrote it. Not every address of
 * Google's is here, because keys of an installation may be kept there.
 */
const THEIRS =
  /(^|\.)(xero|intuit|sage|sageone)\.com\.?$|^(www|content|oauth2|(content-)?(drive|sheets|docs))\.googleapis\.com\.?$/;
/** Asks for tokens or gives an approval back, which is no part of what is read. */
const APPROVALS = [
  /^POST identity\.xero\.com\/connect\/token$/,
  /^DELETE api\.xero\.com\/Connections\/[0-9a-f-]{36}$/,
  /^POST oauth\.platform\.intuit\.com\/oauth2\/v1\/tokens\/bearer$/,
  /^POST developer\.api\.intuit\.com\/v2\/oauth2\/tokens\/revoke$/,
  /^POST oauth\.accounting\.sage\.com\/(token|revoke)$/,
  /^POST oauth2\.googleapis\.com\/(token|revoke)$/,
];
const wouldWrite = (method: string, host: string, path: string) =>
  THEIRS.test(host) && method !== 'GET' && !APPROVALS.some((one) => one.test(`${method} ${host}${path}`));

/** The way out for the API and the worker. Everything goes through the guard. */
export class Outside {
  readonly #guard: URL;
  readonly #tokens: TokenMaker;
  readonly #wait: number;
  readonly #ca: string | undefined;
  constructor(options: { guard: string; tokens: TokenMaker; wait?: number; ca?: string }) {
    this.#guard = new URL(options.guard);
    this.#tokens = options.tokens;
    this.#wait = options.wait ?? 30_000;
    this.#ca = options.ca;
  }

  /** A plain connection to one address, already past the guard. */
  connect(behalf: Behalf, use: PassageClaims['use'], host: string, port: number): Promise<Socket> {
    const token = this.#tokens.passage({ ...behalf, use, host, port }, 60);
    return new Promise((done, fail) => {
      const asked = httpRequest({
        host: this.#guard.hostname,
        port: this.#guard.port,
        method: 'CONNECT',
        path: `${isIP(host) === 6 ? `[${host}]` : host}:${port}`,
        headers: { 'proxy-authorization': `Bearer ${token}` },
        timeout: LONGER_THAN_THE_GUARD,
        agent: false,
      });
      asked.on('connect', (answer, socket, head) => {
        if (answer.statusCode === 200) {
          // A server that speaks first can be heard together with the guard's answer
          if (head.length) socket.unshift(head);
          return done(socket);
        }
        socket.destroy();
        fail(new EgressError((answer.headers['x-refused'] as Refusal | undefined) ?? 'guard-unreachable'));
      });
      asked.on('timeout', () => asked.destroy(new Error('late')));
      asked.on('error', () => fail(new EgressError('guard-unreachable')));
      asked.end();
    });
  }

  /** The text records of a name. None is an answer too. The guard looks them up, because nothing else can. */
  texts(behalf: Behalf, name: string): Promise<string[]> {
    const token = this.#tokens.passage({ ...behalf, use: 'names', host: name, port: 53 }, 60);
    return new Promise((done, fail) => {
      const asked = httpRequest(new URL(TEXTS, this.#guard), {
        headers: { 'proxy-authorization': `Bearer ${token}` },
        timeout: this.#wait,
        agent: false,
      });
      asked.on('response', (answer) => {
        const chunks: Buffer[] = [];
        answer.on('data', (chunk: Buffer) => chunks.push(chunk));
        answer.on('error', () => fail(new EgressError('guard-unreachable')));
        answer.on('end', () =>
          answer.statusCode === 200
            ? done(JSON.parse(Buffer.concat(chunks).toString('utf8')))
            : fail(new EgressError((answer.headers['x-refused'] as Refusal | undefined) ?? 'guard-unreachable')),
        );
      });
      asked.on('timeout', () => asked.destroy(new Error('late')));
      asked.on('error', () => fail(new EgressError('guard-unreachable')));
      asked.end();
    });
  }

  /** One HTTPS request. A redirect is an error, because it would lead somewhere that was not agreed. */
  async send(behalf: Behalf, r: Outgoing, most = 10 * 1024 * 1024, wait = this.#wait): Promise<Answer> {
    const { answer, stop, stopped } = await this.#open(behalf, r, wait);
    const status = answer.statusCode ?? 0;
    if (status >= 300 && status < 400) throw stop('redirect-refused');
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of whole(answer, stop, stopped)) {
      size += chunk.length;
      if (size > most) throw stop('answer-too-large');
      chunks.push(chunk);
    }
    const bytes = Buffer.concat(chunks);
    return { status, headers: answer.headers, body: bytes.toString('utf8'), bytes };
  }

  /**
   * Fetches the file that somebody gave a link to. Shared files are often behind another address, so this is the one
   * place where a redirect is followed (SEC-21). Each goes past the guard like the first, and takes nothing along.
   */
  async download(behalf: Behalf, link: string, limits: Partial<typeof DOWNLOAD> = {}): Promise<Download> {
    const { redirects, most, whole: wait, slowest } = { ...DOWNLOAD, ...limits };
    const until = Date.now() + wait;
    let url = link;
    for (let i = 0; i <= redirects; i++) {
      const left = until - Date.now();
      if (left <= 0) throw new EgressError('timed-out', true);
      const asked = { method: 'GET', url, headers: { accept: '*/*', 'user-agent': 'ChurnGrid' } };
      const { answer, stop, stopped } = await this.#open(behalf, asked, this.#wait, left);
      const { statusCode: status = 0, headers } = answer;
      if (status >= 300 && status < 400) {
        stop('redirect-refused');
        const next = headers.location ?? '';
        if (!URL.canParse(next, url) || new URL(next, url).protocol !== 'https:') break;
        url = new URL(next, url).href;
        continue;
      }
      // Nothing says where it ends, so one that broke off half way would look like all of it
      if (status === 200 && !headers['content-length'] && !headers['transfer-encoding'])
        throw stop('connection-failed');
      const [began, quiet] = [Date.now(), this.#wait];
      async function* body() {
        let size = 0;
        for await (const chunk of whole(answer, stop, stopped)) {
          size += chunk.length;
          if (size > most) throw stop('answer-too-large');
          const took = Date.now() - began;
          if (took > quiet && size < took * slowest) throw stop('timed-out');
          yield chunk;
        }
      }
      return { status, headers, body: body() };
    }
    throw new EgressError('redirect-refused', true);
  }

  /** As far as the first of the answer. It ends when nothing comes for a while, or after `all` whatever comes. */
  async #open(behalf: Behalf, r: Outgoing, quiet: number, all = quiet) {
    const url = URL.canParse(r.url) ? new URL(r.url) : undefined;
    if (url?.protocol !== 'https:' || url.username || url.password) throw new EgressError('address-not-valid');
    const host = url.hostname.replace(/^\[|\]$/g, '');
    try {
      // Often something that another service gave out, such as a token. Further down it would throw half way
      for (const [name, value] of Object.entries(r.headers ?? {})) validateHeaderValue(name, value);
    } catch {
      throw new EgressError('connection-failed');
    }
    const method = r.method ?? 'POST';
    if (wouldWrite(method, host, url.pathname)) throw new EgressError('would-write');
    const socket = await this.connect(behalf, 'web', host, Number(url.port || 443));
    return new Promise<Opened>((done, fail) => {
      let sent = false;
      let answered: IncomingMessage | undefined;
      let over: EgressError | undefined;
      const stop: Stop = (problem) => {
        over ??= new EgressError(problem, sent);
        clearTimeout(timer);
        fail(over);
        asked.destroy();
        socket.destroy();
        return over;
      };
      const until = Date.now() + all;
      let timer = setTimeout(() => stop('timed-out'), Math.min(quiet, all));
      const tls = tlsConnect({
        socket,
        // The name is still checked against the certificate, although the guard chose the address
        ...(isIP(host) ? { host } : { servername: host }),
        minVersion: 'TLSv1.2',
        ...(this.#ca ? { ca: this.#ca } : {}),
      });
      // Nothing of the request goes out before the two have agreed on how to keep it secret
      tls.on('secureConnect', () => {
        sent = true;
      });
      // All of the answer may be here and still wait to be read. What happens to the connection then no longer matters
      const broke = (problem: EgressProblem) => answered?.complete || stop(problem);
      tls.on('error', () => broke(sent ? 'connection-failed' : 'certificate-refused'));
      if (quiet < all) tls.setTimeout(quiet, () => stop('timed-out'));
      const asked = httpsRequest(url, {
        ...{ method, headers: r.headers, createConnection: () => tls },
        // Otherwise the server is told that somebody came to port 80 for it, and some send people there
        defaultPort: 443,
      });
      asked.on('response', (answer) => {
        answered = answer;
        clearTimeout(timer);
        timer = setTimeout(() => stop('timed-out'), until - Date.now());
        done({ answer, stop, stopped: () => over });
      });
      asked.on('error', () => broke('connection-failed'));
      // Some answers end without another word, such as 101 for a change of protocol. After any other this does nothing,
      // because some of it may still wait to be read
      asked.on('close', () => answered || stop('connection-failed'));
      asked.end(r.body);
    });
  }
}
type Stop = (problem: EgressProblem) => EgressError;
interface Opened {
  answer: IncomingMessage;
  /** Hangs up. Gives back what went wrong first. */
  stop: Stop;
  stopped: () => EgressError | undefined;
}

/** Every piece of an answer. One that breaks off is an error, and whoever stops half way hangs up. */
async function* whole(answer: IncomingMessage, stop: Stop, stopped: Opened['stopped']): AsyncGenerator<Buffer> {
  try {
    yield* answer;
    // An answer that was let go of ends as if that were all of it
    if (stopped() || !answer.complete) throw stop('connection-failed');
  } catch {
    throw stop('connection-failed');
  } finally {
    stop('connection-failed');
  }
}
