import type { Auth, Mail } from '@churngrid/auth';
import { EgressError } from '@churngrid/egress';
import { notTaken } from '@churngrid/notifications';

/**
 * Sends each email and remembers an address that the mail server refuses for good, so that somebody can see why a person
 * gets nothing. An answer that comes back later goes to the sender's mailbox, where only people can read it.
 * `log` hears of every email that is not taken, and never to whom it was.
 */
export function posting(
  auth: Pick<Auth, 'mailed'>,
  send: (mail: Mail) => Promise<void>,
  log: (entry: object) => void = () => {},
) {
  // It has left or not, whether or not this can be written down. Failing here would send it twice
  const said = ({ to }: Mail, taken: boolean) => auth.mailed(to, taken).catch(() => {});
  return async (mail: Mail): Promise<void> => {
    try {
      await send(mail);
    } catch (error) {
      const one = notTaken(error);
      const { responseCode, code } = error as { responseCode?: unknown; code?: unknown };
      const answer = typeof responseCode === 'number' ? { answer: responseCode } : {};
      if (one) log({ event: 'email-refused', forGood: one.forGood, ...answer });
      // The others may still leave, and then nothing else says so. Its message may quote data
      else log({ event: 'email-not-sent', error: typeof code === 'string' ? code : nameOf(error), ...answer });
      if (one?.forGood && one.address) await said(mail, false);
      throw error;
    }
    await said(mail, true);
  };
}

const nameOf = (error: unknown) => (error instanceof Error ? error.name : typeof error);

/** Why the mail server does not take a sign-in, in words for whoever set it up. */
export function mailFault(error: unknown): string {
  const { code, responseCode } = error as { code?: unknown; responseCode?: unknown };
  const problem = error instanceof EgressError ? error.problem : undefined;
  if (code === 'EAUTH')
    return Number(responseCode) < 500
      ? 'The mail server cannot check the sign-in at this moment. Try again in a few minutes.'
      : 'The mail server refused the name or the password.';
  if (problem === 'address-refused')
    return "The mail server is on your own network. Add a line with its address to infra/.env, such as CHURNGRID_ALLOW_PRIVATE='10.1.2.3'.";
  if (problem === 'name-not-found') return 'There is no server with this name.';
  if (problem === 'port-refused') return 'ChurnGrid uses only the ports 465 and 587 for email.';
  if (problem === 'guard-unreachable') return 'The outbound guard does not answer. Give this again in a minute.';
  if (problem === 'timed-out' || problem === 'connection-failed' || code === 'ETIMEDOUT')
    return 'The mail server does not answer. Check its name and port, and whether a firewall is in between.';
  return 'The mail server answered, but no encrypted connection came about. Check the port: 465 or 587.';
}
