// The test of an installation (FR-181, FR-182, NFR-11): an empty Linux machine with Docker and git, which is a throwaway
// container, gets ChurnGrid with `./churngrid install`, and somebody signs in. Then it moves to a new release and back,
// and has to go back by itself from one with a broken migration, from one that does not start and from one without pages.
// The releases are made up here, from what is committed. All that it makes in the Docker of this computer is that one
// container with its volume, which are removed at the end, on a failure and on Ctrl+C. What ChurnGrid makes is inside it.
// It takes more than half an hour, because the machine has nothing to begin with and builds five releases.
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:https';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { codeAt, stepAt } from '../packages/auth/src/totp.ts';

const place = mkdtempSync(join(tmpdir(), 'churngrid-install-'));
const machine = `churngrid-install-${process.pid}`;
const IMAGE = 'docker:29-dind@sha256:2e5afaf0dca61bfd7da2939d4d446772b9fdcd2f9da0d18a4613d4a454dfb30c';
const run = (command, args, input) =>
  new Promise((done) => {
    let output = '';
    const child = spawn(command, args);
    for (const stream of [child.stdout, child.stderr])
      stream.on('data', (text) => {
        output += text;
      });
    child.on('close', (status) => done({ status, output: output.trim() }));
    child.stdin.end(input ?? '');
  });
const must = async (command, args, input) => {
  const { status, output } = await run(command, args, input);
  if (status !== 0) throw new Error(`${command} ${args.slice(0, 4).join(' ')}: ${output.slice(-3000)}`);
  return output;
};
/** A command on the machine, as somebody would type it in the folder of the app. */
const type = (line, input) =>
  run('docker', ['exec', '-i', '-w', '/srv/churngrid-app', machine, 'sh', '-c', line], input);
const wait = (seconds) => new Promise((next) => setTimeout(next, seconds * 1000));
let started = Date.now();
const took = () => (Date.now() - started) / 1000;
const say = (text) => console.log(`${took().toFixed(0).padStart(5)}s  ${text}`);
let failed = false;
let pulled = false;
function tidy() {
  // With the volume that holds everything Docker made on that machine
  const { status, stderr } = spawnSync('docker', ['rm', '--force', '--volumes', machine], { encoding: 'utf8' });
  if (status !== 0 && !/no such container/i.test(stderr ?? '')) {
    failed = true;
    console.error(`${machine} is still there. Give: docker rm --force --volumes ${machine}\n${stderr ?? ''}`);
  }
  // Only if it was not on this computer before. It stays if somebody else uses it by now
  if (pulled) spawnSync('docker', ['image', 'rm', IMAGE]);
  rmSync(place, { recursive: true, force: true });
}
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'])
  process.once(signal, () => {
    tidy();
    process.exit(1);
  });
const check = (what, ok, more = '') => {
  if (!ok) failed = true;
  say(`${ok ? 'ok    ' : 'FAILED'} ${what}${ok || !more ? '' : `:\n${more.slice(-3000)}`}`);
};

// --- Two repositories with made-up releases, from what is committed here

const app = join(place, 'churngrid-app');
const git = (at, ...args) => {
  const who = ['-c', 'user.name=Made up', '-c', 'user.email=made-up@example.com', '-c', 'core.autocrlf=false'];
  const { status, stderr } = spawnSync('git', ['-C', at, ...who, ...args], { encoding: 'utf8' });
  if (status !== 0) throw new Error(stderr);
};
const MIGRATION = 'packages/db/migrations/9999_made_up.sql';
const release = (name, from, files) => {
  git(app, 'checkout', '-q', '--detach', from);
  for (const [file, text] of Object.entries(files)) writeFileSync(join(app, file), text);
  git(app, 'add', '-A');
  git(app, 'commit', '-qm', `Made-up release ${name}`);
  git(app, 'tag', '-am', `Made up for a test`, name);
};
function makeReleases() {
  for (const name of ['churngrid-app', 'churngrid-engine']) {
    git(place, 'clone', '-q', '--no-local', '-c', 'core.autocrlf=false', resolve('..', name), name);
    git(join(place, name), 'tag', '-am', 'Made up for a test', 'v900.1.0');
  }
  const consoleFile = readFileSync(join(app, 'infra', 'images', 'console.Dockerfile'), 'utf8');
  const note = (text) => `comment on schema churngrid is '${text}';\n`;
  release('v900.2.0', 'v900.1.0', { [MIGRATION]: note('two') });
  release('v900.3.0', 'v900.2.0', { [MIGRATION.replace('9999', '99991')]: `${note('three')}select 1 / 0;\n` });
  release('v900.4.0', 'v900.2.0', {
    [MIGRATION.replace('9999', '99992')]: note('four'),
    'apps/api/src/api.ts': "throw new Error('Made up: this release does not start');\n",
  });
  // It runs, and answers nobody
  release('v900.5.0', 'v900.2.0', {
    'infra/images/console.Dockerfile': `${consoleFile}\nCMD ["node", "-e", "setInterval(() => {}, 1e9)"]\n`,
  });
  for (const name of ['v900.2.0', 'v900.3.0', 'v900.4.0', 'v900.5.0'])
    git(join(place, 'churngrid-engine'), 'tag', '-am', 'Made up for a test', name);
  for (const name of ['churngrid-app', 'churngrid-engine'])
    git(join(place, name), 'bundle', 'create', '-q', join(place, `${name}.bundle`), '--all');
}

// --- Somebody in a browser, through the front door

const HOME = 'https://localhost';
const EMAIL = 'marta@harbour.example';
const PASSWORD = 'otter candle bridge 42';
let port;
const ask = (path, { body, cookie, token } = {}) =>
  new Promise((done, fail) => {
    const headers = {
      host: 'localhost',
      origin: HOME,
      'user-agent': 'Mozilla/5.0 (X11; Linux x86_64) Firefox/140.0',
      ...(body ? { 'content-type': 'application/json' } : {}),
      ...(cookie ? { cookie } : {}),
      ...(token ? { 'x-churngrid-token': token } : {}),
    };
    // Nobody vouches for a certificate of this name
    const options = { host: '127.0.0.1', port, path, servername: 'localhost', rejectUnauthorized: false, headers };
    const sent = request({ ...options, method: body ? 'POST' : 'GET' }, (answer) => {
      let text = '';
      answer.on('data', (piece) => {
        text += piece;
      });
      answer.on('end', () => {
        if (answer.statusCode >= 300)
          return fail(new Error(`${path} gave ${answer.statusCode}: ${text.slice(0, 300)}`));
        const cookies = (answer.headers['set-cookie'] ?? []).map((c) => c.split(';')[0]).join('; ');
        done({ cookie: cookies, data: text ? JSON.parse(text) : undefined });
      });
    });
    sent.on('error', fail);
    sent.end(body && JSON.stringify(body));
  });
const firstSignIn = async (link) => {
  await ask('/api/auth/reset', { body: { link, password: PASSWORD } });
  const { cookie } = await ask('/api/auth/sign-in', { body: { email: EMAIL, password: PASSWORD } });
  const { token } = (await ask('/api/me', { cookie })).data;
  const { key } = (await ask('/api/auth/second-step/begin', { body: {}, cookie, token })).data;
  const body = { code: codeAt(key, stepAt(new Date())) };
  return (await ask('/api/auth/second-step/confirm', { body, cookie, token })).cookie;
};

/** What the page Installation says to the Owner, who stays signed in all along. */
const page = async (cookie) => {
  const { id, runs } = (await ask('/api/organisations', { cookie })).data.organisations[0];
  return { runs, ...(await ask(`/api/organisations/${id}/installation`, { cookie })).data };
};
const comment = async () =>
  (
    await type(
      `docker compose -f infra/compose.yml exec -T postgres psql -U postgres -d churngrid -qAtc "select obj_description('churngrid'::regnamespace)"`,
    )
  ).output;

try {
  makeReleases();
  pulled = (await run('docker', ['image', 'inspect', IMAGE])).status !== 0;
  // Never more than this of a computer that others use too. The minutes below are for a machine as small
  const limits = ['--memory', '8g', '--memory-swap', '8g', '--cpus', '4'];
  const options = [
    ...limits,
    '--privileged',
    '--tmpfs',
    '/mnt:size=4g',
    '-p',
    '127.0.0.1::443',
    '-e',
    'DOCKER_TLS_CERTDIR=',
  ];
  await must('docker', ['run', '-d', '--name', machine, ...options, IMAGE]);
  for (let tries = 60; (await run('docker', ['exec', machine, 'docker', 'info'])).status !== 0; await wait(1))
    if (--tries === 0) throw new Error('Docker did not start on the machine');
  port = (await must('docker', ['port', machine, '443'])).split('\n')[0].split(':').at(-1);
  await must('docker', ['exec', machine, 'apk', 'add', '--no-cache', 'git']);
  await must('docker', ['exec', machine, 'mkdir', '/mnt/backups']);
  for (const name of ['churngrid-app', 'churngrid-engine']) {
    await must('docker', ['cp', join(place, `${name}.bundle`), `${machine}:/srv/${name}.bundle`]);
    const line = `cd /srv && git clone -q --mirror ${name}.bundle origin/${name}.git && git clone -q origin/${name}.git ${name} && git -C ${name} checkout -q v900.1.0`;
    await must('docker', ['exec', machine, 'sh', '-c', line]);
  }
  started = Date.now();
  say('An empty machine with Docker and git, and the two repositories');

  const answers = `${HOME}\n/mnt/backups/churngrid\nsaved\nHarbour IT Support\nMarta Ellis\n${EMAIL}\n`;
  const first = await type('./churngrid install', answers);
  check('./churngrid install', first.status === 0, first.output);
  const link = first.output.match(/\/reset#(\S+)/)?.[1];
  const cookie = await firstSignIn(link);
  const minutes = took() / 60;
  check(`the first Owner signs in within 10 minutes (NFR-11): ${minutes.toFixed(1)}`, minutes < 10);
  const again = await type('./churngrid install');
  check('given again, it changes nothing and says so', again.status === 0, again.output);
  let shown = await page(cookie);
  check(
    'the page Installation knows every part and the release',
    shown.runs && shown.release === 'v900.1.0' && shown.parts.every((p) => p.state !== 'fails'),
    JSON.stringify(shown),
  );
  for (let tries = 60; !shown.backups?.last && tries > 0; tries--) {
    await wait(5);
    shown = await page(cookie);
  }
  check('it shows the first backup', Boolean(shown.backups?.last), JSON.stringify(shown));

  const runsNow = async (name) => {
    const now = await page(cookie);
    return now.release === name && now.parts.every((p) => p.state !== 'fails');
  };
  const moved = await type('./churngrid update', 'yes\n');
  check('./churngrid update moves to the next release', moved.status === 0, moved.output);
  check('it runs, with its change to the database', (await runsNow('v900.2.0')) && (await comment()) === 'two');
  const back = await type('./churngrid back', 'yes\n');
  check('./churngrid back goes to the one before, which works with that change', back.status === 0, back.output);
  check('it runs', await runsNow('v900.1.0'));
  const once = await type('./churngrid update', 'yes\n');
  check('and forward again', once.status === 0 && (await runsNow('v900.2.0')), once.output);

  // What the database says after each shows whether its change stayed
  for (const [name, what, words, left] of [
    ['v900.3.0', 'a broken migration', 'division by zero', 'two'],
    ['v900.4.0', 'a release that does not start', 'v900.4.0 did not start', 'four'],
    ['v900.5.0', 'a release without pages', 'Pages: They do not answer', 'four'],
  ]) {
    const { status, output } = await type('./churngrid update', 'yes\n');
    check(`${what} ends the update`, status === 1 && output.includes(`to ${name}`) && output.includes(words), output);
    check(
      'the release from before runs again by itself',
      output.includes('v900.2.0 runs as before') && (await runsNow('v900.2.0')) && (await comment()) === left,
      output,
    );
    // It is withdrawn, so that the next one is offered
    for (const repository of ['churngrid-app', 'churngrid-engine'])
      for (const at of [repository, `origin/${repository}.git`])
        await must('docker', ['exec', machine, 'git', '-C', `/srv/${at}`, 'tag', '-d', name]);
  }
} catch (error) {
  failed = true;
  console.error(error);
} finally {
  tidy();
}
process.exitCode = failed ? 1 : 0;
