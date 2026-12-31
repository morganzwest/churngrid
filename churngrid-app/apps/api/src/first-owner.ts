/** Makes the first organisation and its Owner, and prints the link where they choose a password. Run once, by hand. */
import { createInterface } from 'node:readline';
import { AuthFault } from '@churngrid/auth';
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
  const questions = { organisation: 'Name of the organisation', name: 'Your name', email: 'Your email' };
  const form = { organisation: '', name: '', email: '' };
  let link: string | undefined;
  for (let open = Object.keys(questions) as (keyof typeof form)[]; !link; ) {
    for (const field of open) form[field] = await ask(questions[field]);
    // Only what cannot be used is asked again
    link = await auth.firstOwner(form).catch((error) => {
      if (!(error instanceof AuthFault) || !error.faults.length) throw error;
      process.stdout.write(`\n${error.faults.map((f) => f.message).join('\n')}\n`);
      open = open.filter((field) => error.faults.some((f) => f.field === field));
      return undefined;
    });
  }
  process.stdout.write(`
Open this link to choose your password. It works once and lasts 24 hours. Whoever opens it first becomes the Owner, so do not pass it on.

${link}

If it runs out, run this command again with the same email.
`);
} catch (error) {
  const { message, code } = error as Error & { code?: number };
  process.stderr.write(`\n${message}\nNothing was made. Give the command again.\n`);
  // Three tells `./churngrid install` that there is nothing left to do
  process.exitCode = code === 3 ? 3 : 1;
} finally {
  terminal.close();
  await db.close();
}
