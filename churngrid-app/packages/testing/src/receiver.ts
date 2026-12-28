import { createServer } from 'node:https';
import type { AddressInfo } from 'node:net';
import { generate } from 'selfsigned';

export interface Received {
  path: string;
  headers: Record<string, string>;
  body: string;
}
/** Somebody else's system that takes webhooks, on this machine. `answer` says what it does with the next ones. */
export async function startReceiver(host: string) {
  const { private: key, cert } = await generate([{ name: 'commonName', value: host }], {
    keyType: 'ec',
    extensions: [{ name: 'subjectAltName', altNames: [{ type: 2, value: host }] }],
  });
  const received: Received[] = [];
  const receiver = {
    received,
    /** The status it answers with, or nothing at all. */
    answer: (_: Received): number | undefined | Promise<number> => 200,
    ca: cert,
    port: 0,
    stop: () =>
      new Promise<void>((done) => {
        server.closeAllConnections();
        server.close(() => done());
      }),
  };
  const server = createServer({ key, cert }, async (request, response) => {
    let body = '';
    for await (const chunk of request) body += chunk;
    const got = { path: request.url ?? '', headers: request.headers as Record<string, string>, body };
    received.push(got);
    const status = await receiver.answer(got);
    const headers = { 101: { connection: 'upgrade', upgrade: 'x' }, 302: { location: 'https://elsewhere.example/' } };
    if (status) response.writeHead(status, headers[status as keyof typeof headers]).end('ok');
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  receiver.port = (server.address() as AddressInfo).port;
  return receiver;
}
