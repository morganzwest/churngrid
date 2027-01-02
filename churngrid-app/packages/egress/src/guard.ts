import { resolveTxt, lookup as systemLookup } from 'node:dns/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { connect, type Socket } from 'node:net';
import type { PassageClaims } from '@churngrid/contract';
import type { TokenChecker } from '@churngrid/tokens';
import { AddressRules, portOk } from './address.ts';

export const REFUSALS = {
  'token-refused': 407,
  'port-refused': 403,
  'address-refused': 403,
  'too-many': 429,
  'name-not-found': 502,
  'connection-failed': 502,
  'timed-out': 504,
} as const;
export type Refusal = keyof typeof REFUSALS;

/** What the guard writes down about each attempt. The address and size, and never what was said. */
export interface Passed {
  at: string;
  org: string | null;
  job: string | null;
  host: string;
  port: number;
  outcome: 'connected' | 'looked-up' | Refusal;
  sent?: number;
  received?: number;
}

export interface GuardOptions {
  checker: TokenChecker;
  allow?: string[];
  log?: (entry: Passed) => void;
  /** Given only by tests. */
  lookup?: (host: string) => Promise<string[]>;
  texts?: (name: string) => Promise<string[][]>;
  dial?: (address: string, port: number) => Socket;
  wait?: number;
  idle?: number;
  most?: number;
}

/** Where the text records of a name are asked for, with a token that names it. */
export const TEXTS = '/texts';

const split = (target: string) => {
  const match = target.match(/^(?:\[([0-9a-f:.]+)\]|([^:[\]]+)):(\d{1,5})$/i);
  return match ? { host: (match[1] ?? match[2] ?? '').toLowerCase(), port: Number(match[3]) } : undefined;
};

/** The guard has answered by then, whatever it found. Whoever asks it waits longer, or could not tell it from a broken one. */
const WAIT = 10_000;
export const LONGER_THAN_THE_GUARD = WAIT + 5000;

/**
 * The only part of ChurnGrid with a way out. Others ask it to connect, with a token that names one address.
 * It looks the name up itself, checks every answer, and connects to an address it checked and never to the name,
 * so a name that changes its answer a moment later gains nothing (SEC-21).
 */
export function makeGuard(options: GuardOptions): Server {
  const rules = new AddressRules(options.allow);
  const wait = options.wait ?? WAIT;
  const lookup = options.lookup ?? (async (host) => (await systemLookup(host, { all: true })).map((a) => a.address));
  const dial = options.dial ?? ((address, port) => connect({ host: address, port }));
  const open = new Map<string, number>();

  const find = async (host: string, wait: number): Promise<string[] | Refusal> => {
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<Refusal>((done) => {
      timer = setTimeout(done, wait, 'timed-out');
    });
    const found = await Promise.race([lookup(host).catch((): Refusal => 'name-not-found'), late]);
    clearTimeout(timer);
    if (typeof found === 'string') return found;
    if (found.length === 0) return 'name-not-found';
    // One bad answer among good ones is enough to refuse
    return found.every((address) => rules.ok(address)) ? found : 'address-refused';
  };
  const reach = (address: string, port: number, wait: number) =>
    new Promise<Socket | Refusal>((done) => {
      const socket = dial(address, port);
      const timer = setTimeout(() => finish('timed-out'), wait);
      const finish = (result: Socket | Refusal) => {
        clearTimeout(timer);
        if (typeof result === 'string') socket.destroy();
        done(result);
      };
      socket.once('connect', () => finish(socket));
      socket.on('error', () => finish('connection-failed'));
    });

  const texts = options.texts ?? resolveTxt;
  const passageOf = (request: IncomingMessage) => {
    const token = request.headers['proxy-authorization']?.match(/^Bearer (\S+)$/)?.[1];
    return options.checker.passage(token ?? '');
  };
  /** The text records of one name, for proving that somebody runs a domain (FR-21). */
  const readTexts = async (request: IncomingMessage, response: ServerResponse) => {
    let claims: PassageClaims;
    try {
      claims = passageOf(request);
      if (claims.use !== 'names') throw new Error('For something else');
    } catch {
      return response.writeHead(REFUSALS['token-refused'], { 'x-refused': 'token-refused' }).end();
    }
    const { org, job, host, port } = claims;
    const say = (outcome: Passed['outcome']) =>
      options.log?.({ at: new Date().toISOString(), org, job, host, port, outcome });
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<Refusal>((done) => {
      timer = setTimeout(done, wait, 'timed-out');
    });
    const found = await Promise.race([
      texts(host).catch((e: { code?: string }): string[][] | Refusal =>
        // There is no such name, or it has no text. Either is an answer
        e.code === 'ENOTFOUND' || e.code === 'ENODATA' ? [] : 'connection-failed',
      ),
      late,
    ]);
    clearTimeout(timer);
    if (typeof found === 'string') {
      say(found);
      return response.writeHead(REFUSALS[found], { 'x-refused': found }).end();
    }
    say('looked-up');
    // A long text arrives in pieces
    const all = found.slice(0, 100).map((pieces) => pieces.join('').slice(0, 1000));
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(all));
  };

  const server = createServer((request, response) => {
    if (request.url === TEXTS && request.method === 'GET') return void readTexts(request, response);
    // It is not an ordinary proxy: nothing can be fetched through it in the clear
    response.writeHead(request.url === '/health' ? 200 : 405).end();
  });
  server.on('connect', async (request, near: Socket, head: Buffer) => {
    near.on('error', () => near.destroy());
    const target = split(request.url ?? '');
    let claims: PassageClaims | undefined;
    const say = (outcome: Passed['outcome'], more: Partial<Passed> = {}) =>
      options.log?.({
        at: new Date().toISOString(),
        org: claims?.org ?? null,
        job: claims?.job ?? null,
        // Before the token is known to be good, what it asks for is not repeated
        host: claims ? claims.host : '',
        port: claims ? claims.port : 0,
        outcome,
        ...more,
      });
    const refuse = (why: Refusal) => {
      say(why);
      near.end(
        `HTTP/1.1 ${REFUSALS[why]} Refused\r\nx-refused: ${why}\r\ncontent-length: 0\r\nconnection: close\r\n\r\n`,
      );
    };
    try {
      claims = passageOf(request);
    } catch {
      return refuse('token-refused');
    }
    // A token opens the one address it names
    if (!target || target.host !== claims.host.toLowerCase() || target.port !== claims.port)
      return refuse('token-refused');
    if (!portOk(claims.use, claims.port)) return refuse('port-refused');
    const owner = claims.org ?? 'installation';
    const now = open.get(owner) ?? 0;
    if (now >= (options.most ?? 40)) return refuse('too-many');
    open.set(owner, now + 1);
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      const left = (open.get(owner) ?? 1) - 1;
      if (left > 0) open.set(owner, left);
      else open.delete(owner);
    };
    try {
      const until = Date.now() + wait;
      const addresses = await find(target.host, wait);
      if (typeof addresses === 'string') {
        release();
        return refuse(addresses);
      }
      let far: Socket | Refusal = 'connection-failed';
      const few = addresses.slice(0, 4);
      for (const [i, address] of few.entries()) {
        far = await reach(address, target.port, (until - Date.now()) / (few.length - i));
        if (typeof far !== 'string') break;
      }
      if (typeof far === 'string') {
        release();
        return refuse(far);
      }
      const socket = far;
      if (near.destroyed) {
        socket.destroy();
        return release();
      }
      say('connected');
      const idle = options.idle ?? 300_000;
      let last: NodeJS.Timeout | undefined;
      const close = () => {
        clearTimeout(last);
        near.destroy();
        socket.destroy();
        if (!released) say('connected', { sent: socket.bytesWritten, received: socket.bytesRead });
        release();
      };
      // One side has hung up in good order. The other still gets what waits for it, and what it says goes nowhere. It is
      // read all the same, because a system that closes with something unread may drop what it has not sent yet.
      // Each byte of that would start the limit for a quiet side again, so there is one that nothing moves
      const finish = (other: Socket) => {
        if (released || other.destroyed) return close();
        last ??= setTimeout(close, idle);
        other.unpipe().resume().end(close);
      };
      for (const side of [near, socket]) side.setTimeout(idle, close);
      // An error is always followed by this
      near.on('close', (broken) => (broken ? close() : finish(socket)));
      // When it had said everything, an error after that takes nothing away from what it said
      socket.on('close', () => (socket.readableEnded ? finish(near) : close()));
      near.write('HTTP/1.1 200 Connected\r\n\r\n');
      if (head.length) socket.write(head);
      near.pipe(socket).pipe(near);
    } catch {
      release();
      refuse('connection-failed');
    }
  });
  server.requestTimeout = wait;
  server.headersTimeout = wait;
  server.maxHeadersCount = 20;
  return server;
}
