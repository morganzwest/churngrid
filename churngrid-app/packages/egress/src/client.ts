import { request as httpRequest, validateHeaderValue } from 'node:http';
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
}

/**
 * Somebody's books are only ever read, whatever an approval would allow (FR-139). The guard cannot see inside a
 * connection, so this is where a call that would write is stopped, whoever wrote it.
 */
const BOOKS = /(^|\.)(xero|intuit|sage|sageone)\.com\.?$/;
/** Asks for tokens or gives an approval back, which is no part of the books. */
const APPROVALS = [
  /^POST identity\.xero\.com\/connect\/token$/,
  /^DELETE api\.xero\.com\/Connections\/[0-9a-f-]{36}$/,
  /^POST oauth\.platform\.intuit\.com\/oauth2\/v1\/tokens\/bearer$/,
  /^POST developer\.api\.intuit\.com\/v2\/oauth2\/tokens\/revoke$/,
  /^POST oauth\.accounting\.sage\.com\/(token|revoke)$/,
];
const wouldWrite = (method: string, host: string, path: string) =>
  BOOKS.test(host) && method !== 'GET' && !APPROVALS.some((one) => one.test(`${method} ${host}${path}`));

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
      asked.on('connect', (answer, socket) => {
        if (answer.statusCode === 200) return done(socket);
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
  async send(behalf: Behalf, r: Outgoing, most = 10 * 1024 * 1024): Promise<Answer> {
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
    return new Promise((done, fail) => {
      let sent = false;
      const stop = (problem: EgressProblem) => {
        fail(new EgressError(problem, sent));
        asked.destroy();
        socket.destroy();
      };
      const timer = setTimeout(() => stop('timed-out'), this.#wait);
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
      tls.on('error', () => stop('certificate-refused'));
      const asked = httpsRequest(url, { method, headers: r.headers, createConnection: () => tls });
      asked.on('response', (answer) => {
        const status = answer.statusCode ?? 0;
        if (status >= 300 && status < 400) return stop('redirect-refused');
        const chunks: Buffer[] = [];
        let size = 0;
        answer.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > most) return stop('answer-too-large');
          chunks.push(chunk);
        });
        answer.on('error', () => stop('connection-failed'));
        answer.on('end', () => {
          clearTimeout(timer);
          done({ status, headers: answer.headers, body: Buffer.concat(chunks).toString('utf8') });
          tls.destroy();
        });
      });
      asked.on('error', () => stop('connection-failed'));
      asked.on('close', () => {
        clearTimeout(timer);
        // Some answers end without another word, such as 101 for a change of protocol. After any other this does nothing
        stop('connection-failed');
      });
      asked.end(r.body);
    });
  }
}
