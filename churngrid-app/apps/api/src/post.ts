import type { Auth, Mail } from '@churngrid/auth';
import { notTaken } from '@churngrid/notifications';

/**
 * Sends each email and remembers an address that the mail server refuses for good, so that somebody can see why a person
 * gets nothing. An answer that comes back later goes to the sender's mailbox, where only people can read it.
 */
export function posting(auth: Pick<Auth, 'mailed'>, send: (mail: Mail) => Promise<void>) {
  // It has left or not, whether or not this can be written down. Failing here would send it twice
  const said = ({ to }: Mail, taken: boolean) => auth.mailed(to, taken).catch(() => {});
  return async (mail: Mail): Promise<void> => {
    try {
      await send(mail);
    } catch (error) {
      const one = notTaken(error);
      if (one?.forGood && one.address) await said(mail, false);
      throw error;
    }
    await said(mail, true);
  };
}
