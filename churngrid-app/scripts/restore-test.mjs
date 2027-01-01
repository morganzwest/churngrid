// The restore drill of a release, and the proof of NFR-8: installs ChurnGrid as docs/RUNNING.md says, uses it, loses it,
// gets it back from its backups and measures what was lost. Everything it makes has its own name, and is removed at the end.
// It takes about ten minutes, because it waits for backups as they come by themselves.
import { spawn, spawnSync } from 'node:child_process';
import { chownSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { codeAt, stepAt } from '../packages/auth/src/totp.ts';

const place = mkdtempSync(join(tmpdir(), 'churngrid-restore-'));
const [backups, secrets] = [join(place, 'backups'), join(place, 'secrets.env')];
mkdirSync(backups);
// On Linux the folder has to belong to the user of the backup program, as docs/RUNNING.md says. Only root can do that
if (process.platform === 'linux') chownSync(backups, 70, 70);
const HOME = 'https://churngrid.localhost';
const env = { ...process.env, CHURNGRID_NAME: `churngrid-restore-${process.pid}` };
const run = (args, input) =>
  new Promise((done) => {
    let output = '';
    const child = spawn('docker', ['compose', '--env-file', secrets, '-f', 'infra/compose.yml', ...args], { env });
    for (const stream of [child.stdout, child.stderr])
      stream.on('data', (text) => {
        output += text;
      });
    child.on('close', (status) => done({ ok: status === 0, output: output.trim() }));
    child.stdin.end(input ?? '');
  });
const must = async (args, input) => {
  const { ok, output } = await run(args, input);
  if (!ok) throw new Error(`docker compose ${args.slice(0, 3).join(' ')}: ${output.slice(-3000)}`);
  return output;
};
const psql = (query) => must(['exec', '-T', 'postgres', 'psql', '-U', 'postgres', '-d', 'churngrid', '-qAtc', query]);
const wait = (seconds) => new Promise((next) => setTimeout(next, seconds * 1000));
const until = async (what, seconds, look) => {
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await wait(2)) {
    const found = await look();
    if (found) return found;
  }
  throw new Error(`Waited ${seconds} seconds for ${what}`);
};
const started = Date.now();
const say = (text) => console.log(`${((Date.now() - started) / 1000).toFixed(0).padStart(4)}s  ${text}`);

/** Asks the API from inside its own container, as the front door would. */
const ask = async (path, { method = 'GET', body, cookie, token, raw } = {}) => {
  const headers = {
    origin: HOME,
    'user-agent': 'Mozilla/5.0 (Windows NT 10.0) Firefox/140.0',
    ...(body ? { 'content-type': raw ? 'application/octet-stream' : 'application/json' } : {}),
    ...(cookie ? { cookie } : {}),
    ...(token ? { 'x-churngrid-token': token } : {}),
  };
  const asked = { path, method, headers, body: raw ? body : body && JSON.stringify(body) };
  const code = `let t='';process.stdin.on('data',d=>t+=d).on('end',async()=>{const {path,...o}=JSON.parse(t);const a=await fetch('http://127.0.0.1:8000'+path,o);console.log(JSON.stringify({status:a.status,cookie:a.headers.getSetCookie().map(c=>c.split(';')[0]).join('; '),text:await a.text()}))})`;
  const answer = JSON.parse(await must(['exec', '-T', 'api', 'node', '-e', code], JSON.stringify(asked)));
  if (answer.status >= 300) throw new Error(`${method} ${path} gave ${answer.status}: ${answer.text.slice(0, 300)}`);
  return { cookie: answer.cookie, data: answer.text ? JSON.parse(answer.text) : undefined };
};
const post = (path, body, more = {}) => ask(path, { method: 'POST', body, ...more });

const EMAIL = 'marta@harbour.example';
const PASSWORD = 'otter candle bridge 42';
let key;
/** Somebody signs in with their password and their app, and gets what a change needs. */
const signIn = async () => {
  const { cookie: half } = await post('/api/auth/sign-in', { email: EMAIL, password: PASSWORD });
  const first = { cookie: half, token: (await ask('/api/me', { cookie: half })).data.token };
  const code = () => codeAt(key, stepAt(new Date()));
  let done;
  if (key) {
    // A code works once, so a second sign-in within half a minute waits for the next
    await wait(31);
    done = await post('/api/auth/second-step', { code: code(), trust: false }, first);
  } else {
    ({ key } = (await post('/api/auth/second-step/begin', {}, first)).data);
    done = await post('/api/auth/second-step/confirm', { code: code() }, first);
  }
  const { cookie } = done;
  const { token } = (await ask('/api/me', { cookie })).data;
  return { cookie, token };
};
/** The reader opens the file with the organisation's key, so this proves the keys, the file and the database together. */
const looked = (at, who, id) =>
  until('the reader to look at the file', 120, async () => {
    const { data } = await ask(`${at}/uploads/one?id=${id}`, who);
    if (data.status === 'refused') throw new Error(`The file was refused: ${data.problem}`);
    return data.status === 'ready' && data.found.tables[0];
  });

const PROGRAMS = ['postgres', 'storage', 'api', 'worker', 'reader', 'backup'];
const start = () => must(['up', '-d', '--wait', '--no-deps', ...PROGRAMS.filter((p) => p !== 'worker')]);
const points = () =>
  must(['exec', '-T', 'backup', 'node', 'main.mjs', 'points']).then(
    (text) => new Date(text.match(/ to (\S+)/)[1]),
    () => undefined,
  );
const lastPoint = (after, seconds) =>
  until('the next backup', seconds, async () => {
    const at = await points();
    return at > after && at;
  });
/** A row every second or two until it is told to stop, to see how much of the end is lost. */
const keepMarking = () => {
  let going = true;
  const all = (async () => {
    for (; going; await wait(1)) await psql('insert into public.marks default values');
  })();
  // Whoever stops it hears of a fault
  all.catch(() => {});
  return () => {
    going = false;
    return all;
  };
};
const marks = async () =>
  new Date(await psql(`select to_char(max(at) at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') from public.marks`));
const lose = (...volumes) =>
  must(['down', '--timeout', '1']).then(() => {
    for (const volume of volumes) {
      const { status, stderr } = spawnSync('docker', ['volume', 'rm', `${env.CHURNGRID_NAME}_${volume}`]);
      if (status !== 0) throw new Error(String(stderr));
    }
  });

let failed = false;
const check = (what, ok, more = '') => {
  if (!ok) failed = true;
  say(`${ok ? 'ok    ' : 'FAILED'} ${what}${more ? `: ${more}` : ''}`);
};
try {
  const first = spawnSync(
    process.execPath,
    ['infra/first-run.mjs', '--file', secrets, '--address', HOME, '--backups', backups],
    { encoding: 'utf8' },
  );
  if (first.status !== 0) throw new Error(first.stderr);
  await must(['build', '--quiet', 'prepare', 'first-owner', 'api', 'worker', 'reader', 'backup', 'restore']);
  say('Images built');
  await must(['up', '-d', '--wait', 'postgres', 'storage']);
  await must(['run', '--rm', '-T', 'prepare']);
  await start();
  await must(['up', '-d', '--no-deps', 'worker']);
  say('Installed');

  const made = await must(
    ['run', '--rm', '-T', '--no-deps', 'first-owner'],
    `Harbour IT Support\nMarta Ellis\n${EMAIL}\n`,
  );
  const link = made.match(/\/reset#(\S+)/)?.[1];
  check('the first Owner gets a link', Boolean(link));
  await post('/api/auth/reset', { link, password: PASSWORD });
  const again = await run(['run', '--rm', '-T', '--no-deps', 'first-owner'], `X\nY\nz@harbour.example\n`);
  check('nobody gets a second one', !again.ok && again.output.includes('has an account here already'));
  let who = await signIn();
  const { id: org } = (await ask('/api/organisations', who)).data.organisations[0];
  const { id: workspace } = (await post(`/api/organisations/${org}/workspaces`, { name: 'UK clients', about: '' }, who))
    .data;
  const at = `/api/organisations/${org}/workspaces/${workspace}`;
  const file = `Client ID,Name,Monthly Fee\n${Array.from({ length: 300 }, (_, i) => `C${1000 + i},Made-up client ${i},${100 + i}`).join('\n')}\n`;
  const { id: upload } = (
    await post(`${at}/uploads`, { name: 'clients.csv', size: file.length, modified: 1_767_000_000_000 }, who)
  ).data;
  await ask(`${at}/uploads/${upload}/pieces/0`, { method: 'PUT', body: file, raw: true, ...who });
  await post(`${at}/uploads/finish`, { id: upload }, who);
  const before = await looked(at, who, upload);
  say('A file was added and read');

  await psql('create table public.marks (at timestamptz not null default clock_timestamp())');
  const stopMarking = keepMarking();
  const early = await lastPoint(new Date(), 300);
  const drills = join(backups, 'drills');
  await until(
    'the first drill, which comes by itself',
    300,
    () => existsSync(drills) && readdirSync(drills).length > 0,
  );
  const drill = JSON.parse(await must(['exec', '-T', 'backup', 'node', 'main.mjs', 'drill']));
  check('the drill beside a running installation passes', drill.ok, JSON.stringify(drill));
  // The worst moment is right before the next backup
  let point = await lastPoint(early, 300);
  while (Date.now() - point.getTime() < 112_000) {
    await wait(1);
    point = (await points()) ?? point;
  }
  await stopMarking();
  const wrote = await marks();

  say('Now the database and the files are lost');
  await must(['kill']);
  const lostAt = Date.now();
  await lose('postgres', 'storage', 'backup-scratch');
  await must(['up', '-d', '--wait', 'storage']);
  say((await must(['run', '--rm', '-T', 'restore'])).split('\n').slice(-4).join(' · '));
  await start();
  await must(['up', '-d', '--no-deps', 'worker']);
  who = await signIn();
  const recovered = (Date.now() - lostAt) / 1000;
  const lost = (wrote - (await marks())) / 1000;
  check('at most 5 minutes were lost', lost >= 0 && lost <= 300, `${lost.toFixed(0)} seconds`);
  check('it took at most 2 hours', recovered <= 7200, `${recovered.toFixed(0)} seconds until somebody had signed in`);
  await post(`${at}/uploads/look`, { id: upload, choices: {} }, who);
  const after = await looked(at, who, upload);
  check('the file is there and can be read', JSON.stringify(after) === JSON.stringify(before));

  say('Now somebody starts ChurnGrid afresh with the folder of these backups, and does not restore first');
  await must(['down', '--timeout', '1']);
  const own = { ...env };
  env.CHURNGRID_NAME = `${own.CHURNGRID_NAME}-other`;
  await must(['up', '-d', '--wait', 'postgres', 'storage']);
  await must(['run', '--rm', '-T', 'prepare']);
  const held = readdirSync(backups, { recursive: true }).length;
  await must(['up', '-d', '--no-deps', 'backup']);
  const refused = await until('the backups to refuse the folder', 60, async () =>
    (await run(['logs', 'backup'])).output.includes('holds the backups of another installation'),
  );
  check(
    'nothing is written among the backups of another',
    refused && readdirSync(backups, { recursive: true }).length === held,
  );
  await run(['--profile', 'by-hand', 'down', '--volumes', '--rmi', 'local', '--timeout', '1']);
  env.CHURNGRID_NAME = own.CHURNGRID_NAME;
  await start();

  say('Now somebody goes back to an earlier moment, with a database that was restored once already');
  await lastPoint(new Date(), 300);
  const back = await run(['run', '--rm', '-T', 'restore']);
  check(
    'an installation with a database is not overwritten',
    !back.ok && back.output.includes('There is a database here'),
  );
  await must(['kill']);
  await lose('postgres', 'backup-scratch');
  await must(['up', '-d', '--wait', 'storage']);
  await must(['run', '--rm', '-T', 'restore', 'restore', early.toISOString()]);
  await start();
  const newest = await marks();
  check(
    'it holds what was there then, and nothing later',
    newest <= early,
    `${newest.toISOString()} for ${early.toISOString()}`,
  );
  await signIn();
  await lastPoint(new Date(), 300);
  const last = JSON.parse(await must(['exec', '-T', 'backup', 'node', 'main.mjs', 'drill']));
  check('backups go on from there and can be used', last.ok, JSON.stringify(last));
} catch (error) {
  failed = true;
  console.error(String(error.message ?? error));
  console.error((await run(['logs', '--tail', '25', 'backup', 'postgres', 'api'])).output.slice(-6000));
} finally {
  await run(['--profile', 'by-hand', 'down', '--volumes', '--rmi', 'local', '--timeout', '1']);
  rmSync(place, { recursive: true, force: true });
}
console.log(`\n${failed ? 'Failed' : 'All passed'} in ${((Date.now() - started) / 60_000).toFixed(1)} minutes`);
process.exit(failed ? 1 : 0);
