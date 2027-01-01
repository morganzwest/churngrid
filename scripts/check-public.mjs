// This repository is public. This looks for personal details that do not belong in one.
// With --before-publishing it also reads every past version of every file, and the addresses on the commits.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, resolve } from 'node:path';

process.chdir(resolve(import.meta.dirname, '..'));
const git = (...args) => spawnSync('git', args, { encoding: 'utf8', maxBuffer: 1 << 30 }).stdout ?? '';
const literal = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// The person's own details come from their machine, so that this file does not hold them either. An address set for this
// repository alone was chosen to be public, and so are the name on the licence and the account on GitHub
const agreed = git('config', '--local', 'user.email').trim();
const own = [basename(homedir())].filter(
  (text) => text.length > 3 && !/^(root|runner|ubuntu|admin|administrator|user|home)$/i.test(text),
);

const LOOK_FOR = [
  ['a home folder', /(?:[a-z]:[\\/]+users[\\/]+|\/(?:home|Users)\/)(?!runner\b|node\b|app\b|you\b)[\w.-]+/i],
  ['an email address', /\b[\w.+-]+@(?!(?:[\w-]+\.)*(?:example|test|invalid|localhost)\b)(?:[\w-]+\.)+[a-z]{2,}\b/i],
  ['a private key', /-----BEGIN [A-Z ]*PRIVATE KEY-----\s*\\?n?[A-Za-z0-9+/]{40}/],
  ...(own.length ? [['your own name', new RegExp(`\\b(?:${own.map(literal).join('|')})\\b`, 'i')]] : []),
];
// The last is what a directory calls (SCIM), and not a folder: an ID of ours or its way to search
const ALLOWED = [/git@github\.com/i, /\/v\d[\w.]*@sha256/i, /^\/Users\/(usr_x|\.search)$/];
const SKIP = /(^|\/)(pnpm-lock\.yaml|uv\.lock|icons\.js)$|\.(png|woff2?|ico|parquet|cgf)$/;

let found = 0;
const look = (where, text) => {
  for (const [number, line] of text.split('\n').entries())
    for (const [what, pattern] of LOOK_FOR) {
      const match = line.match(pattern);
      if (!match || ALLOWED.some((ok) => ok.test(match[0]))) continue;
      // Says where, but never repeats what it found
      console.log(`${where}:${number + 1} holds ${what}`);
      found++;
    }
};

const listed = git('ls-files', '-co', '--exclude-standard')
  .split('\n')
  .filter((f) => f && !SKIP.test(f) && existsSync(f));
for (const file of listed) {
  const text = readFileSync(file, 'utf8');
  // Nobody reads a file like this in a review, so only the kinds named above may be here
  if (text.includes('\0')) {
    console.log(`${file} is not text, and is not a kind of file that belongs here`);
    found++;
  }
  look(file, text);
}

if (process.argv.includes('--before-publishing')) {
  const now = new Set(listed);
  for (const line of git('rev-list', '--objects', '--all').split('\n')) {
    const [id, ...rest] = line.split(' ');
    const name = rest.join(' ');
    if (!name || SKIP.test(name) || git('cat-file', '-t', id).trim() !== 'blob') continue;
    if (now.has(name) && git('rev-parse', `HEAD:${name}`).trim() === id) continue;
    look(`${name} in history (${id.slice(0, 8)})`, git('cat-file', 'blob', id));
  }
  const authors = new Set(git('log', '--all', '--format=%ae%n%ce').split('\n').filter(Boolean));
  // GitHub itself makes the merge of a pull request, under its own address
  const open = [...authors].filter((a) => a !== agreed && !/^churngrid@morganwest\.me$|^noreply@github\.com$|@users\.noreply\.github\.com$|@.*\.example$/.test(a));
  if (open.length) {
    console.log(
      `The commits carry ${open.length} email address${open.length > 1 ? 'es' : ''} that nobody agreed to publish`,
    );
    found += open.length;
  }
}
console.log(found ? `${found} to look at` : 'No personal details found');
process.exit(found ? 1 : 0);
