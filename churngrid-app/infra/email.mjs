// Writes the mail server into `.env` beside this file, for `./churngrid email`. The answers come in a line each: server,
// port, name, password and sender. They stand in an address, so each sign that means something there is written in code.
import { chownSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';

const { values: given } = parseArgs({ options: { file: { type: 'string' } } });
const file = given.file ?? `${import.meta.dirname}/.env`;
const [server = '', port, user = '', password = '', from = ''] = readFileSync(0, 'utf8').split(/\r?\n/);
const stop = (why) => {
  console.error(why);
  process.exit(1);
};
if (!/^[a-z\d]([a-z\d.-]*[a-z\d])?$/i.test(server.trim()))
  stop('Enter only the name of the mail server, such as mail.example.');
if (port !== '465' && port !== '587') stop('ChurnGrid sends email through port 465 or 587, which are encrypted.');
// It ends up between quotes and angle brackets
if (!/^[^\s'"<>@]+@[^\s'"<>@]+$/.test(from.trim()))
  stop('Enter one email address for the sender, such as churngrid@example.com.');

const code = (text) => encodeURIComponent(text).replaceAll("'", '%27');
const who = user ? `${code(user)}:${code(password)}@` : '';
const lines = {
  CHURNGRID_MAIL: `${port === '465' ? 'smtps' : 'smtp'}://${who}${server.trim()}:${port}`,
  CHURNGRID_MAIL_FROM: `ChurnGrid <${from.trim()}>`,
};
const { uid, gid } = statSync(file);
let text = readFileSync(file, 'utf8').trimEnd();
for (const [name, value] of Object.entries(lines)) {
  const line = `${name}='${value}'`;
  // In place of the one that counts, or of the example
  const old = new RegExp(`^${name}=.*$`, 'm').exec(text) ?? new RegExp(`^#${name}=.*$`, 'm').exec(text);
  text = old ? text.slice(0, old.index) + line + text.slice(old.index + old[0].length) : `${text}\n${line}`;
}
// Whole or not at all, because this file is the only one with the keys
writeFileSync(`${file}.new`, `${text}\n`, { mode: 0o600 });
if (process.getuid?.() === 0) chownSync(`${file}.new`, uid, gid);
renameSync(`${file}.new`, file);
