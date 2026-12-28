// Every threat in the plan has a test, and docs/THREAT_MODEL.md says which. This checks that each is still there.
// `--run` runs them, and nothing else.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const THREATS = 24;
const page = readFileSync('docs/THREAT_MODEL.md', 'utf8');
const rows = [...page.matchAll(/^\| T-(\d+) +\|(.*)\|$/gm)].map(([, n, row]) => ({
  n: Number(n),
  tests: [...row.matchAll(/\[(.+?)\]\(\.\.\/(\S+?\.(?:test\.ts|py|mjs))\)/g)].map(([, title, file]) => ({
    title,
    file,
  })),
}));
const problems = [];
let unseen = 0;
for (let n = 1; n <= THREATS; n++)
  if (rows.filter((r) => r.n === n && r.tests.length > 0).length !== 1) problems.push(`T-${n} has no test`);
const all = rows.flatMap((r) => r.tests.map((t) => ({ ...t, n: r.n })));
for (const { n, title, file } of all) {
  const inEngine = file.startsWith('../churngrid-engine/');
  // The engine is another repository. Without it beside this one there is nothing to look at
  if (inEngine && !existsSync('../churngrid-engine')) {
    unseen++;
    continue;
  }
  const text = existsSync(file) ? readFileSync(file, 'utf8') : '';
  const lines = text.split('\n');
  const at = lines.findIndex((l) => l.includes(file.endsWith('.py') ? `def ${title}(` : `'${title}'`));
  const line = lines[at];
  const there = line !== undefined && !/^\s*(\/\/|#|\*)/.test(line) && !/\bdescribe\.(skip|todo)\b/.test(text);
  if (!there) problems.push(`T-${n}: “${title}” is not in ${file}`);
  // In Python it stands in the lines above. Some run only on Linux (`skipif`), and the page says which
  const above = lines.slice(0, Math.max(0, at));
  const marks = above.slice(above.findLastIndex((l) => !l.startsWith('@')) + 1).join('\n');
  if (/\.(skip|todo|skipIf)\(/.test(line ?? '') || /mark\.(skip|xfail)\b/.test(marks))
    problems.push(`T-${n}: “${title}” is skipped`);
}
for (const problem of problems) console.error(problem);
if (problems.length > 0) process.exit(1);
if (!process.argv.includes('--run')) {
  console.log(`${THREATS} threats, ${all.length} tests${unseen ? `. ${unseen} in the engine were not looked at` : ''}`);
  process.exit(0);
}

const node = (args, cwd = '.') => spawnSync(process.execPath, args, { stdio: 'inherit', cwd }).status === 0;
const under = (folder) => all.filter((t) => t.file.startsWith(folder));
const vitest = all.filter((t) => t.file.endsWith('.ts'));
const names = vitest.map((t) => t.title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/%[sj]/g, '.*'));
const files = (tests) => [...new Set(tests.map((t) => t.file))];
const python = (project, tests, cwd = '.') =>
  node(
    [
      resolve('scripts/uv.mjs'),
      ...['run', '--project', project, 'pytest', '-c', `${project}/pyproject.toml`],
      ...new Set(tests.map((t) => `${t.file.replace('../churngrid-engine/', '')}::${t.title}`)),
    ],
    cwd,
  );
const passed = [
  python('python/reader', under('python/reader/')),
  python('python/service', under('python/service/')),
  python('.', under('../churngrid-engine/'), '../churngrid-engine'),
  node(['node_modules/vitest/vitest.mjs', 'run', ...files(vitest), '-t', `(${names.join('|')})$`]),
];
if (process.platform !== 'linux')
  console.log('Left out, because only Linux can do it: test_shut_in.py, test_stops_a_job_that_wants_too_much_memory');
console.log('Left out: what is marked “whole installation”. `pnpm check:network` runs it');
process.exit(passed.every(Boolean) ? 0 : 1);
