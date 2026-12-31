import { EgressError } from '@churngrid/egress';
import { describe, expect, it } from 'vitest';
import { mailFault, posting } from '../src/post.ts';

const MAIL = { to: 'marta@harbour.example', subject: 'A subject', text: 'Some text' };
const fault = (code: string, command: string, responseCode?: number) =>
  Object.assign(new Error('Not taken'), { code, command, responseCode });
const sending = (error?: Error, mailed?: () => Promise<void>) => {
  const said: [string, boolean][] = [];
  const auth = { mailed: mailed ?? (async (to: string, taken: boolean) => void said.push([to, taken])) };
  const send = posting(auth, async () => {
    if (error) throw error;
  });
  return { said, sent: send(MAIL) };
};
describe('an email that leaves', () => {
  it('says that the address works', async () => {
    const { said, sent } = sending();
    await sent;
    expect(said).toEqual([[MAIL.to, true]]);
  });
  it('is not sent again because that could not be written down', async () => {
    await sending(undefined, () => Promise.reject(new Error('No database'))).sent;
  });
});
describe('an email that is not taken', () => {
  it('says so of an address that is refused for good', async () => {
    const { said, sent } = sending(fault('EENVELOPE', 'RCPT TO', 550));
    await expect(sent).rejects.toThrow('Not taken');
    expect(said).toEqual([[MAIL.to, false]]);
  });
  it.each([
    ['refused for now', fault('EENVELOPE', 'RCPT TO', 450)],
    ['refused for what is in it', fault('EMESSAGE', 'DATA', 554)],
    ['held up by a server that is away', fault('ECONNECTION', 'CONN')],
    ['refused with the sender', fault('EENVELOPE', 'MAIL FROM', 550)],
  ])('says nothing of the address when it is %s', async (_, error) => {
    const { said, sent } = sending(error);
    await expect(sent).rejects.toThrow('Not taken');
    expect(said).toEqual([]);
  });
});
describe('a mail server that cannot be used', () => {
  it.each([
    ['the name or the password', Object.assign(new Error('Invalid login'), { code: 'EAUTH', responseCode: 535 })],
    ['at this moment', Object.assign(new Error('Busy'), { code: 'EAUTH', responseCode: 454 })],
    ['CHURNGRID_ALLOW_PRIVATE', new EgressError('address-refused')],
    ['no server with this name', new EgressError('name-not-found')],
    ['465 and 587', new EgressError('port-refused')],
    ['does not answer', new EgressError('timed-out')],
    ['no encrypted connection', Object.assign(new Error('self-signed certificate'), { code: 'ESOCKET' })],
  ])('says %s', (words, error) => {
    expect(mailFault(error)).toContain(words);
  });
});
