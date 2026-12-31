// Checks what the pages of a repository promise: that each link leads somewhere, and that each command is there.
// `node scripts/pages.mjs ../churngrid-engine` looks at another repository.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';

const root = process.argv[2] ?? '.';
// With pages that are not committed yet
const pages = execFileSync('git', ['ls-files', '-co', '--exclude-standard', '*.md'], { cwd: root, encoding: 'utf8' });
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
for (const page of pages.split('\n').filter((p) => p && existsSync(join(root, p)))) {
  const text = read(join(root, page));
  // Examples in code are not links
  const prose = withoutCode(text).replaceAll(/`[^`\n]*`/g, '');
  const targets = [
    ...prose.matchAll(/\]\(<?([^)\s>]+)>?\)/g),
    ...prose.matchAll(/^\[[^\]]+\]: (\S+)$/gm),
    ...prose.matchAll(/(?:src|srcset|href)="([^"]+)"/g),
  ];
  for (const [, target] of targets) {
    if (/^(https?|mailto):/.test(target)) continue;
    links++;
    const [path, anchor] = target.split('#');
    const file = path ? join(root, dirname(page), decodeURI(path)) : join(root, page);
    // Tests of the engine are named here, and it may not be beside this one
    if (file.includes('churngrid-engine') && !existsSync('../churngrid-engine')) continue;
    if (!existsSync(file)) problems.push(`${page}: ${target} does not exist`);
    else if (anchor && statSync(file).isFile() && file.endsWith('.md') && !anchorsOf(read(file)).includes(anchor))
      problems.push(`${page}: ${target} names a heading that is not there`);
  }
  for (const [, name] of text.matchAll(/\bpnpm ((?:check|dev|db|contract):[a-z]+|check|try|sample|format)\b/g))
    if (!scripts[name]) problems.push(`${page}: there is no command “pnpm ${name}”`);
  for (const [, file] of text.matchAll(/\bnode ((?:scripts|style)\/[\w-]+\.mjs)/g))
    if (!existsSync(join(root, file)) && !(root === '.' && existsSync(join('../churngrid-engine', file))))
      problems.push(`${page}: there is no ${file}`);
}
for (const problem of problems) console.error(problem);
if (problems.length > 0) process.exit(1);
console.log(`${links} links in ${pages.trim().split('\n').length} pages`);
