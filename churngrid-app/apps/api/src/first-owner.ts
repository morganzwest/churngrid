/** Makes the first organisation and its Owner, and prints the link where they choose a password. Run once, by hand. */
import { createInterface } from 'node:readline';
import { makeParts, readSettings } from './settings.ts';

const terminal = createInterface({ input: process.stdin });
const lines = terminal[Symbol.asyncIterator]();
const ask = async (question: string) => {
  process.stdout.write(`${question}\n> `);
  const { value, done } = await lines.next();
  if (done) throw new Error('Stopped before the last question.');
  return value;
};
const { auth, db } = makeParts(readSettings());
try {
  // Before anybody has typed three answers for nothing
  if (!(await auth.nobodyYet()))
    throw Object.assign(new Error('Somebody has an account here already. Ask them for an invitation.'), { code: 3 });
  const form = {
    organisation: await ask('Name of the organisation'),
    name: await ask('Your name'),
    email: await ask('Your email'),
  };
  const link = await auth.firstOwner(form);
  process.stdout.write(`
Open this link to choose your password. It works once and lasts 24 hours. Whoever opens it first becomes the Owner, so do not pass it on.

${link}

If it runs out, run this command again with the same email.
`);
} catch (error) {
  const { message, faults = [], code } = error as Error & { faults?: { message: string }[]; code?: number };
  process.stderr.write(
    `\n${faults.length ? faults.map((f) => f.message).join('\n') : message}\nNothing was made. Give the command again.\n`,
  );
  // Three tells `./churngrid install` that there is nothing left to do
  process.exitCode = code === 3 ? 3 : 1;
} finally {
  terminal.close();
  await db.close();
}
