import { createServer } from 'node:https';
import type { AddressInfo } from 'node:net';
import { generate } from 'selfsigned';

export interface Asked {
  method: string;
  url: URL;
  headers: Record<string, string>;
  body: string;
}
export interface Said {
  status: number;
  /** Sent as JSON, unless it is made of bytes. */
  body?: unknown;
  headers?: Record<string, string>;
}
/**
 * A stand-in for a service on the internet, on this machine only, with a certificate for its name. No answer at all: it
 * hangs up.
 */
export async function startStandIn(
  host: string,
  answer: (asked: Asked) => Said | undefined | Promise<Said | undefined>,
) {
  const { private: key, cert } = await generate([{ name: 'commonName', value: host }], {
    keyType: 'ec',
    extensions: [{ name: 'subjectAltName', altNames: [{ type: 2, value: host }] }],
  });
  const server = createServer({ key, cert }, async (request, response) => {
    let body = '';
    for await (const chunk of request) body += chunk;
    const said = await answer({
      method: request.method ?? '',
      url: new URL(request.url ?? '/', `https://${host}`),
      headers: request.headers as Record<string, string>,
      body,
    });
    // The request itself has ended by now, and to end it again would do nothing
    if (!said) return void request.socket.destroy();
    response.writeHead(said.status, { 'content-type': 'application/json', ...said.headers });
    const { body: given = '' } = said;
    response.end(given instanceof Uint8Array || given === '' ? given : JSON.stringify(given));
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  return {
    host,
    ca: cert,
    port: (server.address() as AddressInfo).port,
    stop: () =>
      new Promise<void>((done) => {
        server.closeAllConnections();
        server.close(() => done());
      }),
  };
}
