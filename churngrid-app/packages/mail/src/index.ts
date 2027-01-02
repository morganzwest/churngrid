import { isIP } from 'node:net';
import type { Outside } from '@churngrid/egress';
import { createTransport, type Transporter } from 'nodemailer';

export interface Message {
  to: string;
  subject: string;
  text: string;
}
export interface MailServer {
  /** Such as smtps://name:password@smtp.example:465, or smtp:// for port 587, which then has to switch to TLS. */
  url: string;
  /** The address messages come from. */
  from: string;
  /** Given only by tests. */
  ca?: string;
}

/** Sends plain text through the installation's own mail server, by way of the guard. Always over TLS. */
export class Mailer {
  readonly #outside: Outside;
  readonly #server: MailServer;
  constructor(outside: Outside, server: MailServer) {
    this.#outside = outside;
    this.#server = server;
  }
  async #with(work: (transport: Transporter) => Promise<unknown>): Promise<void> {
    const url = new URL(this.#server.url);
    const secure = url.protocol === 'smtps:';
    const host = url.hostname;
    const port = Number(url.port || (secure ? 465 : 587));
    // The installation's own mail, on nobody's behalf
    const connection = await this.#outside.connect({ org: null, job: null }, 'mail', host, port);
    const transport = createTransport({
      host,
      port,
      secure,
      requireTLS: true,
      connection,
      tls: {
        minVersion: 'TLSv1.2',
        // An address is no name to ask for, and Node refuses it there. It is still checked against the certificate
        ...(isIP(host) ? {} : { servername: host }),
        ...(this.#server.ca ? { ca: this.#server.ca } : {}),
      },
      ...(url.username
        ? { auth: { user: decodeURIComponent(url.username), pass: decodeURIComponent(url.password) } }
        : {}),
      disableFileAccess: true,
      disableUrlAccess: true,
      connectionTimeout: 20_000,
      greetingTimeout: 20_000,
      socketTimeout: 30_000,
    });
    try {
      await work(transport);
    } finally {
      transport.close();
      connection.destroy();
    }
  }
  /** Reaches the server and signs in, and sends nothing. */
  check(): Promise<void> {
    return this.#with((transport) => transport.verify());
  }
  send(message: Message): Promise<void> {
    return this.#with((transport) =>
      transport.sendMail({
        from: this.#server.from,
        to: { name: '', address: message.to },
        subject: message.subject.replace(/[\r\n]+/g, ' '),
        text: message.text,
        // Asks other systems not to answer with an out-of-office message
        headers: { 'Auto-Submitted': 'auto-generated' },
      }),
    );
  }
}
