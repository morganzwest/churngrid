import { once } from 'node:events';
import { get } from 'node:http';
import { createServer as createHttps } from 'node:https';
import { type AddressInfo, connect, createServer as createTcp, type Server, Socket } from 'node:net';
import { newId } from '@churngrid/contract';
import { makeTokenKeys, TokenChecker, TokenMaker } from '@churngrid/tokens';
import { generate } from 'selfsigned';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { EgressError, makeGuard, Outside, type Passed } from '../src/index.ts';

const PUBLIC = '93.184.216.34';
const org = newId('organisation');
const me = { org, job: null };
const keys = makeTokenKeys();
const tokens = new TokenMaker(keys.privateKey);

const names: Record<string, () => string[]> = {};
const texts: Record<string, () => string[][] | Promise<string[][]>> = {
  '_churngrid.harbour.example': () => [['one'], ['in ', 'two pieces']],
  '_churngrid.slow.example': () => new Promise(() => {}),
  '_churngrid.broken.example': () => {
    throw Object.assign(new Error('The server failed'), { code: 'ESERVFAIL' });
  },
};
const lookups: string[] = [];
const dialled: string[] = [];
const log: Passed[] = [];
const servers: { close(): unknown }[] = [];
/** Larger than what fits between two machines at once, so that some of it always waits to be read. */
const FILE = Buffer.alloc(3 * 1024 * 1024, 'client,fee\n');
const heard: object[] = [];
let guard: string;
let ca: string;
let web: Server;
let echo: Server;
const portOf = (server: Server) => (server.address() as AddressInfo).port;
const listen = async <T extends Server>(server: T) => {
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  servers.push(server);
  return server;
};

beforeAll(async () => {
  const pair = await generate([{ name: 'commonName', value: 'hooks.example' }], {
    keyType: 'ec',
    extensions: [{ name: 'subjectAltName', altNames: [{ type: 2, value: 'hooks.example' }] }],
  });
  ca = pair.cert;
  web = await listen(
    createHttps({ key: pair.private, cert: pair.cert }, (request, response) => {
      if (request.url === '/upgrade') return response.writeHead(101, { connection: 'upgrade', upgrade: 'x' }).end();
      if (request.url === '/moved') return response.writeHead(302, { location: 'http://169.254.169.254/' }).end();
      if (request.url === '/large') return response.end('x'.repeat(50_000));
      if (request.url === '/never') return;
      const leads: Record<string, string> = {
        '/shared': '/shared/again?a=1',
        '/shared/again?a=1': 'https://hooks.example/file',
        '/round': '/round',
        '/plain': 'http://hooks.example/file',
        '/named': 'https://user:word@hooks.example/file',
        '/inside': 'https://inside.example/file',
        '/nowhere': 'https://',
      };
      const to = leads[request.url ?? ''];
      if (to) return response.writeHead(302, { location: to, 'set-cookie': 'a=b' }).end('Moved');
      if (request.url === '/file') {
        heard.push(request.headers);
        response.writeHead(200, { connection: 'close' });
        return response.end(FILE);
      }
      if (request.url === '/half') {
        response.writeHead(200, { 'content-length': 50_000 }).write('x'.repeat(20_000));
        return setTimeout(() => response.destroy(), 50);
      }
      const pieces: Record<string, Record<string, string | number>> = {
        '/pieces': { 'content-length': 20 },
        '/pieces/more': { 'content-length': 30 },
        '/pieces/endless': { connection: 'close', 'transfer-encoding': 'identity' },
      };
      const head = pieces[request.url ?? ''];
      if (head) {
        response.writeHead(200, head).write('0123456789');
        return setTimeout(() => response.write('0123456789'), 50);
      }
      if (request.url === '/cut')
        return response.socket?.end('HTTP/1.1 200 OK\r\nconnection: close\r\n\r\nid,name\n1,a\n2,');
      if (request.url === '/drip') {
        const more = setInterval(() => response.write('x'), 20);
        return response.on('close', () => clearInterval(more));
      }
      if (request.url === '/quiet') return response.write('x');
      let body = '';
      request.on('data', (d) => {
        body += d;
      });
      request.on('end', () => response.writeHead(201, { 'x-made-up': 'yes' }).end(`${request.method} ${body}`));
    }) as unknown as Server,
  );
  echo = await listen(createTcp((s) => s.on('error', () => {}).pipe(s)));
  const server = await listen(
    makeGuard({
      checker: new TokenChecker(keys.publicKey),
      wait: 500,
      most: 3,
      log: (entry) => log.push(entry),
      texts: async (name) => {
        lookups.push(name);
        const answer = texts[name];
        if (!answer) throw Object.assign(new Error('No such name'), { code: 'ENOTFOUND' });
        return answer();
      },
      lookup: async (host) => {
        lookups.push(host);
        const answer = names[host];
        if (!answer) throw new Error('ENOTFOUND');
        return answer();
      },
      // Stands in for the internet: writes down which address was really used, then connects to a local server
      dial: (address, port) => {
        dialled.push(address);
        const local = { 443: portOf(web), 5432: portOf(echo), 5433: 1 }[port] ?? port;
        // One that says nothing, not even no
        return port === 8443 ? new Socket() : connect({ host: '127.0.0.1', port: local });
      },
    }),
  );
  guard = `http://127.0.0.1:${portOf(server)}`;
});
afterAll(() => {
  for (const s of servers) s.close();
});
beforeEach(() => {
  lookups.length = dialled.length = log.length = 0;
  for (const name of Object.keys(names)) delete names[name];
  names['hooks.example'] = () => [PUBLIC];
  names['db.example'] = () => [PUBLIC];
});
const outside = (options: { wait?: number } = {}) => new Outside({ guard, tokens, ca, wait: 3000, ...options });
const problem = (work: Promise<unknown>) =>
  work.then(
    () => 'connected',
    (e) => (e instanceof EgressError ? e.problem : String(e)),
  );
const database = (host = 'db.example', port = 5432) => outside().connect(me, 'database', host, port);

describe('a link to a file', () => {
  const fetched = async (path: string, limits = {}, wait = 3000) => {
    const { status, body } = await outside({ wait }).download(me, `https://hooks.example${path}`, limits);
    const chunks: Buffer[] = [];
    for await (const chunk of body) {
      // Whoever writes it down is often slower than whoever sends it
      if (chunks.length % 20 === 0) await new Promise((done) => setTimeout(done, 5));
      chunks.push(chunk);
    }
    return { status, file: Buffer.concat(chunks) };
  };

  it('is followed to where the file is, and nothing is taken along', async () => {
    heard.length = 0;
    const { status, file } = await fetched('/shared');
    expect(status).toBe(200);
    expect(file.equals(FILE)).toBe(true);
    // Each of them went past the guard
    expect(lookups).toEqual(['hooks.example', 'hooks.example', 'hooks.example']);
    expect(heard).toEqual([{ host: 'hooks.example', connection: 'close', accept: '*/*', 'user-agent': 'ChurnGrid' }]);
  });

  it('is not followed into a private network, away from https or for ever', async () => {
    names['inside.example'] = () => ['10.0.0.5'];
    expect(await problem(fetched('/inside'))).toBe('address-refused');
    expect(dialled).toEqual([PUBLIC]);
    expect(await problem(fetched('/plain'))).toBe('redirect-refused');
    expect(await problem(fetched('/named'))).toBe('address-not-valid');
    expect(await problem(fetched('/nowhere'))).toBe('redirect-refused');
    lookups.length = 0;
    expect(await problem(fetched('/round'))).toBe('redirect-refused');
    expect(lookups).toHaveLength(6);
  });

  it('ends when there is too much of it, when it breaks off, and when nothing comes', async () => {
    expect(await problem(fetched('/file', { most: 1024 * 1024 }))).toBe('answer-too-large');
    expect(await problem(fetched('/half'))).toBe('connection-failed');
    // Without a length nobody can tell that some of it is missing
    expect(await problem(fetched('/cut'))).toBe('connection-failed');
    expect(await problem(fetched('/quiet', {}, 200))).toBe('timed-out');
    // One that sends a little all the time does not hold a job for ever
    expect(await problem(fetched('/drip', { whole: 300, slowest: 0 }, 200))).toBe('timed-out');
    const began = Date.now();
    expect(await problem(fetched('/drip', {}, 200))).toBe('timed-out');
    expect(Date.now() - began).toBeLessThan(2000);
  });
});

describe('the way out', () => {
  it('carries bytes both ways and writes down how many', async () => {
    const socket = await database();
    socket.write('hello');
    expect(String(await new Promise((done) => socket.once('data', done)))).toBe('hello');
    socket.destroy();
    await expect.poll(() => log.at(-1)).toMatchObject({ org, host: 'db.example', port: 5432, sent: 5, received: 5 });
    expect(JSON.stringify(log)).not.toContain('hello');
  });
  it('sends an HTTPS request and checks the certificate against the name', async () => {
    const answer = await outside().send(me, { url: 'https://hooks.example/', headers: { a: 'b' }, body: 'one' });
    expect(answer).toMatchObject({ status: 201, body: 'POST one' });
    names['other.example'] = () => [PUBLIC];
    expect(await problem(outside().send(me, { url: 'https://other.example/' }))).toBe('certificate-refused');
    const strict = new Outside({ guard, tokens });
    expect(await problem(strict.send(me, { url: 'https://hooks.example/' }))).toBe('certificate-refused');
  });
  it('does not follow a redirect', async () => {
    expect(await problem(outside().send(me, { url: 'https://hooks.example/moved' }))).toBe('redirect-refused');
    expect(lookups).toEqual(['hooks.example']);
  });
  it('does not wait for ever for a server that changes to another protocol', async () => {
    expect(await problem(outside().send(me, { url: 'https://hooks.example/upgrade' }))).toBe('connection-failed');
  });
  it('refuses a header that nobody can send, and is still there afterwards', async () => {
    // As when a provider gives out a token with such a character in it
    const headers = { authorization: 'Bearer a\u0001b' };
    const asked = outside({ wait: 50 }).send(me, { url: 'https://hooks.example/', headers });
    expect(await problem(asked)).toBe('connection-failed');
    // Longer than it waits for an answer
    await new Promise((done) => setTimeout(done, 100));
  });

  it('stops an answer that is too large or never comes', async () => {
    expect(await problem(outside().send(me, { url: 'https://hooks.example/large' }, 1000))).toBe('answer-too-large');
    expect(await problem(outside({ wait: 200 }).send(me, { url: 'https://hooks.example/never' }))).toBe('timed-out');
  });
  it.each(['http://hooks.example/', 'ftp://hooks.example/', 'https://user:word@hooks.example/', 'not an address'])(
    'refuses %s before asking anybody',
    async (url) => {
      expect(await problem(outside().send(me, { url }))).toBe('address-not-valid');
      expect(lookups).toEqual([]);
    },
  );
});

describe('the two ends of a connection', () => {
  /** Stands in for the guard where it matters what arrives together, or how it ends. */
  const instead = async (then: (near: Socket) => void) =>
    `http://127.0.0.1:${portOf(await listen(createTcp((s) => s.on('error', () => {}).once('data', () => then(s)))))}`;
  const YES = 'HTTP/1.1 200 Connected\r\n\r\n';

  it('hears a server that speaks first, also together with the answer of the guard', async () => {
    const at = await instead((near) => near.write(`${YES}220 hello`));
    const socket = await new Outside({ guard: at, tokens }).connect(me, 'mail', 'hooks.example', 587);
    expect(String((await once(socket, 'data'))[0])).toBe('220 hello');
    socket.destroy();
    // What is agreed on top of it hears it too. This is how a server says that it wants no TLS
    const no = await instead((near) =>
      near.write(Buffer.concat([Buffer.from(YES), Buffer.from([21, 3, 3, 0, 2, 2, 40])])),
    );
    const asked = new Outside({ guard: no, tokens, wait: 3000 }).send(me, { url: 'https://hooks.example/' });
    expect(await problem(asked)).toBe('certificate-refused');
  });

  it('keeps an answer that is all there when the connection breaks, and no other', async () => {
    let near: Socket | undefined;
    const at = await instead((s) => {
      near = s;
      s.write(YES);
      s.pipe(connect({ host: '127.0.0.1', port: portOf(web) }).on('error', () => {})).pipe(s);
    });
    const out = new Outside({ guard: at, tokens, ca, wait: 3000 });
    const read = async (path: string) => {
      const { body } = await out.download(me, `https://hooks.example${path}`);
      let got = '';
      for await (const chunk of body) {
        got += chunk;
        if (got.length > 10) continue;
        // The second piece arrives and waits. Then the connection breaks
        await new Promise((done) => setTimeout(done, 300));
        near?.resetAndDestroy();
        await new Promise((done) => setTimeout(done, 100));
      }
      return got;
    };
    expect(await read('/pieces')).toBe('01234567890123456789');
    expect(await problem(read('/pieces/more'))).toBe('connection-failed');
    // Only the end of the connection would say that this is all
    const endless = out.send(me, { url: 'https://hooks.example/pieces/endless' });
    setTimeout(() => near?.resetAndDestroy(), 300);
    expect(await problem(endless)).toBe('connection-failed');
  });

  const SAID = Buffer.alloc(20_000, 'client,fee\n');
  /** The far side has said everything and hung up, and the near side has taken nothing of it yet. */
  const hungUp = async (idle: number) => {
    const entries: Passed[] = [];
    let far: Socket | undefined;
    let near: Socket | undefined;
    let held = false;
    let take = () => {};
    const may = new Promise<void>((done) => {
      take = done;
    });
    const says = await listen(createTcp((s) => s.on('error', () => {}).once('data', () => s.end(SAID))));
    const server = makeGuard({
      ...{ checker: new TokenChecker(keys.publicKey), idle, most: 1, log: (entry: Passed) => entries.push(entry) },
      lookup: async () => [PUBLIC],
      dial: () => {
        far = connect({ host: '127.0.0.1', port: portOf(says) });
        return far;
      },
    });
    // How much a system takes at once differs, so the waiting is done before it gets there
    server.once('connection', (socket: Socket) => {
      near = socket;
      const write = socket._write.bind(socket);
      Object.assign(socket, {
        _writev: null,
        _write: async (...given: Parameters<typeof write>) => {
          if (held) await may;
          write(...given);
        },
      });
    });
    await listen(server);
    const out = new Outside({ guard: `http://127.0.0.1:${portOf(server)}`, tokens });
    const open = () => out.connect(me, 'database', 'db.example', 5432);
    const socket = await open();
    const chunks: Buffer[] = [];
    socket.on('data', (chunk: Buffer) => chunks.push(chunk)).on('error', () => {});
    held = true;
    socket.write('go');
    await expect.poll(() => far?.closed).toBe(true);
    const ends = () => entries.filter((entry) => entry.sent !== undefined);
    const again = () => problem(open().then((s) => s.destroy()));
    return { socket, near: near as unknown as Socket, take, ends, again, got: () => Buffer.concat(chunks) };
  };

  it('gives a slow reader everything that was said before the other side hung up', async () => {
    const { socket, near, take, ends, again, got } = await hungUp(60_000);
    // It still counts as open, and nothing is written down yet
    expect(near.destroyed).toBe(false);
    expect(await again()).toBe('too-many');
    expect(ends()).toEqual([]);
    take();
    await expect.poll(() => socket.closed).toBe(true);
    expect(got().equals(SAID)).toBe(true);
    await expect.poll(ends).toMatchObject([{ org, sent: 2, received: SAID.length }]);
    await expect.poll(again).toBe('connected');
  });

  it('does not wait for ever for a reader that takes nothing, whatever it says', async () => {
    const { socket, near, ends, again } = await hungUp(1000);
    expect(near.destroyed).toBe(false);
    const more = setInterval(() => socket.write('x'), 30);
    await expect.poll(() => near.closed, { timeout: 10_000 }).toBe(true);
    clearInterval(more);
    socket.destroy();
    // What it said after the other side had gone went nowhere
    expect(ends()).toMatchObject([{ sent: 2, received: SAID.length }]);
    await expect.poll(again).toBe('connected');
  });
});

describe('the guard', () => {
  it.each([
    ['a private address', ['10.0.0.5']],
    ['cloud metadata', ['169.254.169.254']],
    ['this machine inside IPv6', ['::ffff:127.0.0.1']],
    ['one bad answer among good ones', [PUBLIC, '192.168.0.1']],
  ])('refuses a name that leads to %s', async (_, answer) => {
    names['db.example'] = () => answer;
    expect(await problem(database())).toBe('address-refused');
    expect(dialled).toEqual([]);
    expect(log.filter((l) => l.host === 'db.example')).toMatchObject([{ outcome: 'address-refused' }]);
  });
  it('is not fooled by a name that changes its answer', async () => {
    let asked = 0;
    names['db.example'] = () => (asked++ === 0 ? [PUBLIC] : ['127.0.0.1']);
    (await database()).destroy();
    // Asked once, and connected to the address that was checked, never to the name
    expect([lookups, dialled]).toEqual([['db.example'], [PUBLIC]]);
    expect(await problem(database())).toBe('address-refused');
  });
  it('answers in time when nothing at the other end does, before whoever asked gives up', async () => {
    names['db.example'] = () => [PUBLIC, '93.184.216.35', '93.184.216.36'];
    const started = Date.now();
    expect(await problem(outside({ wait: 100 }).connect(me, 'web', 'db.example', 8443))).toBe('timed-out');
    expect(Date.now() - started).toBeLessThan(1000);
    expect(dialled).toHaveLength(3);
  });
  it('says why it could not connect', async () => {
    expect(await problem(database('nowhere.example'))).toBe('name-not-found');
    names['empty.example'] = () => [];
    expect(await problem(database('empty.example'))).toBe('name-not-found');
    expect(await problem(database('db.example', 22))).toBe('port-refused');
    expect(await problem(database('db.example', 5433))).toBe('connection-failed');
  });
  it('lets one organisation have only so many open at once', async () => {
    const sockets = await Promise.all([database(), database(), database()]);
    expect(await problem(database())).toBe('too-many');
    const other = await outside().connect({ org: newId('organisation'), job: null }, 'database', 'db.example', 5432);
    for (const s of [...sockets, other]) s.destroy();
    await expect.poll(() => problem(database().then((s) => s.destroy()))).toBe('connected');
  });
  it('opens only the address its token names', async () => {
    const ask = (target: string, token: string) =>
      new Promise<string>((done) => {
        const s = connect({ host: '127.0.0.1', port: Number(new URL(guard).port) }, () =>
          s.write(
            `CONNECT ${target} HTTP/1.1\r\nhost: x\r\n${token && `proxy-authorization: Bearer ${token}\r\n`}\r\n`,
          ),
        );
        s.once('data', (d) => {
          done(String(d).split('\r\n')[1]?.replace('x-refused: ', '') || 'connected');
          s.destroy();
        });
      });
    const token = tokens.passage({ ...me, use: 'database', host: 'db.example', port: 5432 }, 60);
    expect(await ask('db.example:5432', token)).toBe('connected');
    lookups.length = 0;
    for (const [target, t] of [
      ['db.example:5433', token],
      ['hooks.example:5432', token],
      ['db.example', token],
      ['db.example:5432', ''],
      ['db.example:5432', `${token.slice(0, -4)}AAAA`],
      [
        'db.example:5432',
        new TokenMaker(keys.privateKey, () => Date.now() - 120_000).passage(
          { ...me, use: 'database', host: 'db.example', port: 5432 },
          60,
        ),
      ],
    ] as const)
      expect(await ask(target, t), target).toBe('token-refused');
    expect(lookups).toEqual([]);
  });
  it('looks up the text records of the one name its token has', async () => {
    const read = (name: string) => outside().texts(me, `_churngrid.${name}`);
    expect(await read('harbour.example')).toEqual(['one', 'in two pieces']);
    expect(log).toMatchObject([{ org, host: '_churngrid.harbour.example', outcome: 'looked-up' }]);
    expect(await read('nowhere.example')).toEqual([]);
    expect(await problem(read('slow.example'))).toBe('timed-out');
    expect(await problem(read('broken.example'))).toBe('connection-failed');
    lookups.length = 0;
    const web = tokens.passage({ ...me, use: 'web', host: '_churngrid.harbour.example', port: 443 }, 60);
    for (const headers of [{}, { 'proxy-authorization': `Bearer ${web}` }])
      expect(await new Promise((done) => get(`${guard}/texts`, { headers }, (a) => done(a.resume().statusCode)))).toBe(
        407,
      );
    expect(lookups).toEqual([]);
    // And that token opens nothing
    expect(await problem(outside().connect(me, 'names', 'db.example', 5432))).toBe('port-refused');
  });
  it('is not an ordinary proxy', async () => {
    const answer = await globalThis.fetch(`${guard}/anything`);
    expect(answer.status).toBe(405);
    expect((await globalThis.fetch(`${guard}/health`)).status).toBe(200);
  });
});
