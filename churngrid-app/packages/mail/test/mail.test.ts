import { type AddressInfo, connect, type Server } from 'node:net';
import { makeGuard, Outside } from '@churngrid/egress';
import { makeTokenKeys, TokenChecker, TokenMaker } from '@churngrid/tokens';
import { generate } from 'selfsigned';
import { SMTPServer } from 'smtp-server';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { Mailer } from '../src/index.ts';

const keys = makeTokenKeys();
const got: { from: string; to: string[]; text: string; secure: boolean; user: string | undefined }[] = [];
const closing: (() => void)[] = [];
let outside: Outside;
let ca: string;
const portOf = (server: { address(): unknown }) => (server.address() as AddressInfo).port;

beforeAll(async () => {
  const pair = await generate([{ name: 'commonName', value: 'smtp.example' }], {
    keyType: 'ec',
    extensions: [
      {
        name: 'subjectAltName',
        altNames: [
          { type: 2, value: 'smtp.example' },
          { type: 7, ip: '93.184.216.34' },
        ],
      },
    ],
  });
  ca = pair.cert;
  const start = (options: { secure?: boolean; disabledCommands?: string[] }) =>
    new Promise<number>((done) => {
      const server = new SMTPServer({
        ...options,
        key: pair.private,
        cert: pair.cert,
        authOptional: true,
        onAuth: ({ username, password }, _session, answer) =>
          password === 'made up' ? answer(null, { user: username }) : answer(new Error('no')),
        onData(stream, session, answer) {
          let text = '';
          stream.on('data', (d) => {
            text += d;
          });
          stream.on('end', () => {
            const { mailFrom, rcptTo } = session.envelope;
            got.push({
              from: mailFrom ? mailFrom.address : '',
              to: rcptTo.map((r) => r.address),
              text,
              secure: session.secure,
              user: session.user,
            });
            answer();
          });
        },
      });
      server.on('error', () => {});
      const listening = server.listen(0, '127.0.0.1', () => done(portOf(listening)));
      closing.push(() => server.close());
    });
  const ports: Record<number, number> = {
    465: await start({ secure: true }),
    587: await start({}),
    2587: await start({ disabledCommands: ['STARTTLS'] }),
  };
  const guard: Server = makeGuard({
    checker: new TokenChecker(keys.publicKey),
    lookup: async () => ['93.184.216.34'],
    dial: (_, port) => connect({ host: '127.0.0.1', port: ports[port] ?? 1 }),
  });
  await new Promise<void>((done) => guard.listen(0, '127.0.0.1', done));
  closing.push(() => guard.close());
  outside = new Outside({ guard: `http://127.0.0.1:${portOf(guard)}`, tokens: new TokenMaker(keys.privateKey) });
});
afterAll(() => {
  for (const close of closing) close();
});
beforeEach(() => {
  got.length = 0;
});
const mail = { to: 'marta@harbour.example', subject: 'A test', text: 'Hello\n\nChurnGrid\n' };
const mailer = (url: string, more = {}) =>
  new Mailer(outside, { url, from: 'ChurnGrid <no-reply@churngrid.example>', ca, ...more });

it.each([
  'smtps://name:made%20up@smtp.example',
  'smtp://name:made%20up@smtp.example',
  // A server on one's own network may have only an address
  'smtps://name:made%20up@93.184.216.34',
  'smtp://name:made%20up@93.184.216.34',
])('sends over TLS by %s', async (url) => {
  await mailer(url).send(mail);
  expect(got).toHaveLength(1);
  expect(got[0]).toMatchObject({ from: 'no-reply@churngrid.example', to: [mail.to], secure: true, user: 'name' });
  expect(got[0]?.text).toMatch(/Content-Type: text\/plain/);
  expect(got[0]?.text).not.toMatch(/text\/html/);
});
it('tries the sign-in, and sends nothing', async () => {
  await mailer('smtps://name:made%20up@smtp.example').check();
  await expect(mailer('smtps://name:wrong@smtp.example').check()).rejects.toMatchObject({ code: 'EAUTH' });
  expect(got).toEqual([]);
});
it('sends nothing to a server that offers no TLS', async () => {
  await expect(mailer('smtp://smtp.example:2587').send(mail)).rejects.toThrow();
  expect(got).toEqual([]);
});
it('sends nothing to a server with somebody else’s certificate', async () => {
  await expect(mailer('smtps://other.example').send(mail)).rejects.toThrow();
  await expect(mailer('smtps://93.184.216.35').send(mail)).rejects.toThrow();
  await expect(new Mailer(outside, { url: 'smtps://smtp.example', from: 'a@b.example' }).send(mail)).rejects.toThrow();
  expect(got).toEqual([]);
});
it('cannot be given a second address or header through the text', async () => {
  await mailer('smtps://smtp.example').send({ ...mail, subject: 'One\r\nBcc: other@else.example' });
  expect(got[0]?.to).toEqual([mail.to]);
  expect(got[0]?.text).not.toMatch(/^Bcc:/m);
});
it('names the recipient when that is no address, and not when the sender is none', async () => {
  const none = { code: 'EENVELOPE', command: 'API' };
  const url = 'smtps://smtp.example';
  const to = '.marta@harbour.example';
  await expect(mailer(url).send({ ...mail, to })).rejects.toMatchObject({ ...none, rejected: [to] });
  const wrong = mailer(url, { from: 'no@reply@churngrid.example' }).send(mail);
  await expect(wrong).rejects.toMatchObject(none);
  await expect(wrong).rejects.not.toHaveProperty('rejected');
  expect(got).toEqual([]);
});
it('may not use a port that has no TLS or belongs to something else', async () => {
  for (const port of [25, 2375, 3306])
    await expect(mailer(`smtp://smtp.example:${port}`).send(mail)).rejects.toThrow(/port-refused/);
});
