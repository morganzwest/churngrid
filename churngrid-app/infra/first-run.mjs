// Makes every secret of a new installation and writes them to `.env` beside this file, where Compose finds them.
// Run once. It needs nothing but Node, so it also runs in a container, as docs/RUNNING.md shows.
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { chownSync, existsSync, statSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { parseArgs } from 'node:util';

const { values: given } = parseArgs({
  options: { address: { type: 'string' }, backups: { type: 'string' }, file: { type: 'string' } },
});
const file = given.file ?? `${import.meta.dirname}/.env`;
const stop = (why) => {
  console.error(why);
  process.exit(1);
};
// A second set of keys would open nothing that was kept with the first
if (existsSync(file)) stop('This installation has its secrets already. Nothing was changed.');

const checks = {
  address: (text) => {
    const url = URL.parse(text);
    if (url?.protocol !== 'https:' || url.username || url.pathname !== '/' || url.search || url.hash)
      return 'Enter an address that begins with https:// and ends with the name, such as https://churngrid.example';
  },
  backups: (text) => {
    if (!/^(\/|[A-Za-z]:[\\/]).+/.test(text))
      return 'Enter the full path of a folder, such as /mnt/backups/churngrid or D:\\Backups\\churngrid';
    // It stands between quotes in the file, and Compose reads \' as a quote inside it
    if (/['\r\n]/.test(text)) return "Use a folder without an apostrophe (') in its name.";
    if (text.endsWith('\\')) return 'Leave out the \\ at the end.';
  },
};
const questions = {
  address: 'Where will people open ChurnGrid? Such as https://churngrid.example\n> ',
  backups: '\nWhich folder are backups written to? Use another disk or computer, or losing this one loses both\n> ',
};
const terminal = createInterface({ input: process.stdin });
const lines = terminal[Symbol.asyncIterator]();
const answers = {};
for (const [name, question] of Object.entries(questions)) {
  for (let text = given[name]; ; text = undefined) {
    if (text === undefined) {
      process.stdout.write(question);
      const { value, done } = await lines.next();
      if (done) stop('\nStopped before the last question. Nothing was written.');
      text = value;
    }
    answers[name] = text.trim();
    const fault = checks[name](answers[name]);
    if (!fault) break;
    if (given[name] !== undefined) stop(fault);
    console.log(fault);
  }
}
terminal.close();

const password = () => randomBytes(24).toString('base64url');
const key = () => randomBytes(32).toString('base64');
const pair = generateKeyPairSync('ed25519');
writeFileSync(
  file,
  `# The secrets of this installation. Whoever has this file and the data can read everything.
# Keep a copy in a password manager. Never keep one with the backups. Without it, nobody can open them.
CHURNGRID_ADDRESS=${new URL(answers.address).origin}
CHURNGRID_BACKUP_FOLDER='${answers.backups}'

# Wraps the key of every organisation
CHURNGRID_KEY=${key()}
# Opens the backups
CHURNGRID_BACKUP_KEY=${key()}
CHURNGRID_TOKEN_PRIVATE_KEY=${pair.privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64')}
CHURNGRID_TOKEN_PUBLIC_KEY=${pair.publicKey.export({ type: 'spki', format: 'der' }).toString('base64')}
CHURNGRID_ADMIN_PASSWORD=${password()}
CHURNGRID_OWNER_PASSWORD=${password()}
CHURNGRID_APP_PASSWORD=${password()}
CHURNGRID_PRIVACY_PASSWORD=${password()}
CHURNGRID_BACKUP_PASSWORD=${password()}
CHURNGRID_S3_SECRET=${password()}

# What follows is optional. docs/RUNNING.md says what each one does
#CHURNGRID_MAIL='smtps://user:password@mail.example:465'
#CHURNGRID_MAIL_FROM='ChurnGrid <churngrid@example.com>'
#CHURNGRID_TRUSTED_PROXIES='203.0.113.10'
#CHURNGRID_FRONT=http://churngrid.example
`,
  { flag: 'wx', mode: 0o600 },
);
// In a container this runs as root, and whoever starts Compose has to be able to read the file
const { uid, gid } = statSync(import.meta.dirname);
if (process.getuid?.() === 0) chownSync(file, uid, gid);
console.log(`
Every secret was made. They are in ${given.file ?? 'infra/.env'}, and nowhere else.

Keep a copy of that file in a password manager now. Without it nobody can open the data or the backups, and nobody
can make it again. Do not keep a copy with the backups.`);
