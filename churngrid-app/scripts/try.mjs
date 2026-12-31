// Starts ChurnGrid to look at: the console as it ships and the API, on a throwaway database. Everything is gone when
// it stops.
import { spawn, spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { readyServices } from './services.mjs';

const root = resolve(import.meta.dirname, '..');
const stopped = (why) => {
  console.error(`\n  ${why}\n`);
  process.exit(1);
};
if (spawnSync('docker', ['info'], { stdio: 'ignore' }).status !== 0)
  stopped('Docker is not running. Open Docker Desktop, wait until it says that it is running, then try again.');
const images = ['packages/testing/src/images.ts', 'postgres', 'objects'];
if (spawnSync(process.execPath, images, { cwd: root, stdio: 'inherit' }).status !== 0)
  stopped('ChurnGrid needs these images. Look at the connection to the internet, then try again.');
const missing = readyServices();
if (missing) stopped(missing);
console.log('\n  Building the console. The first time takes a minute or two.');
const built = spawnSync('pnpm --filter @churngrid/console build', { cwd: root, shell: true, encoding: 'utf8' });
if (built.status !== 0) stopped(`The console did not build.\n${built.stdout}${built.stderr}`);
console.log('  Starting, with the records of a made-up firm.');

const children = [
  ['apps/api/test/serve.ts', 'http://localhost:53000', '53001', '53002', 'sample'],
  ['apps/console/e2e/serve.mjs', '53000', '53001'],
].map((args) => spawn(process.execPath, args, { cwd: root, stdio: ['ignore', 'ignore', 'pipe'] }));
let said = '';
for (const child of children)
  child.stderr.on('data', (text) => {
    // What each job did is for the tests. Only what went wrong is worth reading here
    for (const line of String(text).split('\n'))
      if (/"(failed|error|unexpected)"|Error/.test(line) && !line.includes('"NotYet"')) console.error(line);
    said = (said + text).slice(-4000);
  });
let ending = false;
const stop = () => {
  ending = true;
  for (const child of children) child.kill();
};
process.on('SIGINT', stop);
for (const child of children)
  child.on('exit', (status) => {
    if (!ending && status) console.error(`\n  It stopped by itself.\n${said}`);
    stop();
  });

const answers = (url) =>
  // biome-ignore lint/style/noRestrictedGlobals: only asks this computer whether they have started
  fetch(url).then(
    (r) => r.ok,
    () => false,
  );
for (const url of ['http://localhost:53000/icon.svg', 'http://127.0.0.1:53001/api/health', 'http://localhost:53002'])
  while (!ending && !(await answers(url))) await new Promise((done) => setTimeout(done, 300));
if (!ending)
  console.log(`
  Ready.

  ChurnGrid   http://localhost:53000
  Emails      http://localhost:53002            (nothing is really sent, so read them here)
  Database    http://localhost:53002/customer   (the made-up firm's own, to connect to)
  HubSpot     a stand-in that opens by itself when you connect it
  Workflow    http://localhost:53002/hubspot/workflow   (sends a record to be scored, as HubSpot would)

  docs/TRYING.md goes through it step by step. \`pnpm sample\` writes the files it uses.
  Use made-up details only. Leave this window open: with Ctrl C everything is gone.
`);
