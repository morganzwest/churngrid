// Checks what the pages of a repository promise: that each link leads somewhere, and that each command is there.
// `node scripts/pages.mjs ../churngrid-engine` looks at another repository.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, posix } from 'node:path';

const root = process.argv[2] ?? '.';
const ENGINE = '../churngrid-engine';
// With what is not committed yet, but without what git ignores: nobody else has that
const files = execFileSync('git', ['ls-files', '-zco', '--exclude-standard'], { cwd: root, encoding: 'utf8' })
  .split('\0')
  .filter((f) => f && existsSync(join(root, f)));
const pages = files.filter((f) => f.endsWith('.md'));
// Windows does not mind a wrong capital, and GitHub does
const there = new Set(files.flatMap((f) => f.split('/').map((_, n, parts) => parts.slice(0, n + 1).join('/'))));
const read = (file) => readFileSync(file, 'utf8');
const scripts = existsSync(join(root, 'package.json')) ? JSON.parse(read(join(root, 'package.json'))).scripts : {};
const withoutCode = (text) => text.replaceAll(/^```.*?^```$/gms, '');

/** What a heading is called in an address, as GitHub does it. */
function anchorsOf(text) {
  const seen = new Map();
  return [...withoutCode(text).matchAll(/^#+ (.+)$/gm)].map(([, heading]) => {
    const plain = heading.replaceAll(/\[(.+?)\]\(.+?\)/g, '$1').trim();
    const name = plain
      .toLowerCase()
      .replaceAll(/[^\p{L}\p{N}\s_-]/gu, '')
      .replaceAll(' ', '-');
    const times = seen.get(name) ?? 0;
    seen.set(name, times + 1);
    return times === 0 ? name : `${name}-${times}`;
  });
}

const problems = [];
let links = 0;
for (const page of pages) {
  const text = read(join(root, page));
  // Examples in code are not links
  const prose = withoutCode(text).replaceAll(/`[^`\n]*`/g, '');
  const targets = [
    ...prose.matchAll(/\]\((?:<([^>]+)>|([^)\s]+))(?: "[^"]*")?\)/g),
    ...prose.matchAll(/^\[[^\]]+\]: (\S+)$/gm),
    ...prose.matchAll(/(?:src|srcset|href)="([^"]+)"/g),
  ];
  for (const [, inBrackets, plain] of targets) {
    const target = inBrackets ?? plain;
    if (/^(https?|mailto):/.test(target)) continue;
    links++;
    const [path, anchor] = target.split('#');
    const inside = path ? posix.join(dirname(page), decodeURI(path)).replace(/\/$/, '') : page;
    const file = join(root, inside);
    // Tests of the engine are named here, and it may not be beside this one
    if (inside.startsWith(`${ENGINE}/`) && !existsSync(ENGINE)) continue;
    if (inside.startsWith('../') ? !existsSync(file) : !there.has(inside))
      problems.push(`${page}: ${target} does not exist`);
    else if (anchor && statSync(file).isFile() && file.endsWith('.md') && !anchorsOf(read(file)).includes(anchor))
      problems.push(`${page}: ${target} names a heading that is not there`);
  }
  for (const [, name] of text.matchAll(/\bpnpm ((?:check|dev|db|contract):[a-z]+|check|try|sample|format)\b/g))
    if (!scripts[name]) problems.push(`${page}: there is no command “pnpm ${name}”`);
  for (const [, file] of text.matchAll(/\bnode ((?:scripts|style)\/[\w-]+\.mjs)/g))
    if (!existsSync(join(root, file)) && !(root === '.' && existsSync(join(ENGINE, file))))
      problems.push(`${page}: there is no ${file}`);
  // A claim that names its test
  for (const [, file, test] of text.matchAll(/`(tests\/\S+\.py)`, `(test_\w+)`/g))
    if (existsSync(ENGINE) && !(existsSync(join(ENGINE, file)) && read(join(ENGINE, file)).includes(`def ${test}(`)))
      problems.push(`${page}: ${file} has no ${test}`);
}
// Two people may have given the same number to a new requirement
const PLAN = '../churngrid/BUILD_PLAN.md';
if (existsSync(PLAN)) {
  const numbers = [...read(PLAN).matchAll(/^(?:- |\| )\*\*(N?FR-\d+)\*\*/gm)].map(([, number]) => number);
  for (const number of numbers.filter((n, i) => numbers.indexOf(n) !== i))
    problems.push(`${PLAN}: ${number} is there twice`);
}
for (const problem of problems) console.error(problem);
if (problems.length > 0) process.exit(1);
console.log(`${links} links in ${pages.length} pages`);
