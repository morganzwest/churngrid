// Starts ChurnGrid to look at: the console and the API on a throwaway database. Everything is gone when it stops.
import { spawn } from 'node:child_process';

const children = [
  ['node', ['apps/api/test/serve.ts', 'http://localhost:53000', '53001', '53002']],
  ['pnpm', ['--filter', '@churngrid/console', 'dev']],
].map(([command, args]) =>
  spawn([command, ...args].join(' '), {
    shell: true,
    stdio: 'inherit',
    env: { ...process.env, CHURNGRID_API: 'http://127.0.0.1:53001' },
  }),
);
console.log(`
  Console   http://localhost:53000
  Emails    http://localhost:53002/?to=you@harbour.example   (nothing is really sent, so read them here)

  Use made-up details only. Stop with Ctrl C.
`);
const stop = () => {
  for (const child of children) child.kill();
};
process.on('SIGINT', stop);
for (const child of children) child.on('exit', stop);
