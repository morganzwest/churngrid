import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, delimiter, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/**
 * `./churngrid` with stand-ins for Docker and for what it asks of the machine. git and the repositories are real.
 * scripts/install-test.mjs does the same with everything real, on a throwaway machine.
 */
const ROOT = join(import.meta.dirname, '..', '..', '..');
const git = (at: string, ...args: string[]) => {
  const who = ['-c', 'user.name=Made up', '-c', 'user.email=made-up@example.com', '-c', 'core.autocrlf=false'];
  const { status, stdout, stderr } = spawnSync('git', ['-C', at, ...who, ...args], { encoding: 'utf8' });
  if (status !== 0) throw new Error(stderr);
  return stdout.trim();
};
// The one that comes with git on Windows
const SH =
  process.platform === 'win32'
    ? join(spawnSync('git', ['--exec-path'], { encoding: 'utf8' }).stdout.trim(), '../../../usr/bin/sh.exe')
    : 'sh';

/** Writes down what it was asked, and answers from the files that a test puts beside it. */
const DOCKER = `#!/bin/sh
line="$*"
line=\${line#compose -f infra/compose.yml }
printf '%s\\n' "$line \${CHURNGRID_RELEASE:-}" >>"$FAKE/asked"
# "2 3 pattern" in \`fails\` lets the second and the third fail of what matches
i=0
while read -r first last pattern; do
  i=$((i + 1))
  case $line in $pattern)
    n=0
    [ ! -e "$FAKE/n$i" ] || read -r n <"$FAKE/n$i"
    n=$((n + 1))
    echo $n >"$FAKE/n$i"
    if [ $n -ge "$first" ] && [ $n -le "$last" ]; then echo "made-up failure of $pattern" >&2; exit 1; fi ;;
  esac
done <"$FAKE/fails"
case $line in
info) ;;
'info --format {{.ServerVersion}}') echo 29.1.0 ;;
'info --format {{.MemTotal}}') cat "$FAKE/memory" ;;
'info --format {{.DockerRootDir}}') echo /var/lib/docker ;;
'info --format {{.SecurityOptions}}') echo '[name=seccomp,profile=builtin]' ;;
'compose version --short') cat "$FAKE/compose" ;;
'volume inspect'*) [ -e "$FAKE/volume" ] ;;
'ps -q --status running'*) [ ! -e "$FAKE/runs" ] || echo made-up-id ;;
'up -d'*' postgres storage') : >"$FAKE/volume" ;;
*'by-hand build') rm -f "$FAKE/before" ;;
'up -d'*' front') : >"$FAKE/runs" ;;
# Whether somebody has come in, and the questions if not
'run --rm -T'*' first-owner') [ -e "$FAKE/owner" ] && exit 3; exit 1 ;;
'config --services') printf '%s\\n' postgres storage prepare backup front console api worker engine reader guard ;;
*'config --images') printf '%s\\n' postgres:18 churngrid-api churngrid-worker churngrid-backup ;;
# Older programs do not have it at all
*'printenv CHURNGRID_RELEASE') [ ! -e "$FAKE/before" ] || exit 1; cat "$FAKE/release" 2>/dev/null; true ;;
*'main.mjs check') echo '  ok      Worker' ;;
*'main.mjs points') cat "$FAKE/points" ;;
*'/infra/first-run.mjs'*)
  shift $(($# - 4)); exec node infra/first-run.mjs "$@" ;;
*'/infra/email.mjs') exec node infra/email.mjs ;;
*'sh -c'*'mkdir'*) [ ! -e "$FAKE/full" ] || { rm "$FAKE/full"; exit 3; } ;;
esac
`;
const STANDINS = {
  docker: DOCKER,
  uname: '#!/bin/sh\necho Linux\n',
  sleep: '#!/bin/sh\necho "$@" >>"$FAKE/slept"\n',
  ss: '#!/bin/sh\ncat "$FAKE/taken" 2>/dev/null\n',
  df: `#!/bin/sh
echo Filesystem
case $2 in /var/lib/docker) echo "/dev/a 0 0 $(cat "$FAKE/free") 0% /" ;; *) echo "/dev/b 0 0 1 0% /mnt" ;; esac
`,
  getent: '#!/bin/sh\nexit 0\n',
  timedatectl: '#!/bin/sh\necho yes\n',
  // Windows has no such rights
  find: '#!/bin/sh\necho "$1"\n',
};

const gb = (n: number) => String(n * 1024 ** 2);
const top = mkdtempSync(join(tmpdir(), 'churngrid-install-'));
afterAll(() => rmSync(top, { recursive: true, force: true }));
const bin = join(top, 'bin');
mkdirSync(bin);
for (const [name, text] of Object.entries(STANDINS)) {
  writeFileSync(join(bin, name), text);
  chmodSync(join(bin, name), 0o755);
}

// Two repositories with three releases. The newest has a tag only in one of them
const source = join(top, 'source');
for (const name of ['churngrid-app', 'churngrid-engine']) {
  const at = join(source, name);
  mkdirSync(at, { recursive: true });
  git(at, 'init', '-q');
  writeFileSync(join(at, 'pyproject.toml'), '');
  if (name === 'churngrid-app') {
    for (const file of ['churngrid', '.gitignore']) cpSync(join(ROOT, file), join(at, file));
    cpSync(join(ROOT, 'infra'), join(at, 'infra'), {
      recursive: true,
      filter: (from) => !/[\\/](\.env|\.update.*|churngrid\.log.*)$/.test(from),
    });
  }
  const versions =
    name === 'churngrid-app' ? ['v1.4.0', 'v1.10.0', 'v1.11.0', 'v2.0.0'] : ['v1.4.0', 'v1.10.0', 'v1.11.0'];
  for (const version of versions) {
    writeFileSync(join(at, 'RELEASE'), version);
    git(at, 'add', '-A');
    git(at, 'commit', '-qm', version);
    git(at, 'tag', '-am', `What is new in ${version}\u001b[2J`, version);
  }
  git(at, 'tag', 'acc-before');
}

const release = (at: string) => readFileSync(join(at, 'RELEASE'), 'utf8');
const ADDRESS = 'https://churngrid.example';
// Its parent has to be there
const FOLDER = '/usr/churngrid-backups';
const ANSWERS = `${ADDRESS}\n${FOLDER}\nsaved\n`;

let count = 0;
/** A machine of its own for each test, so that they can run beside each other. */
function machine(like?: string) {
  const place = join(top, String(count++));
  const [app, engine, fake] = [join(place, 'churngrid-app'), join(place, 'churngrid-engine'), join(place, 'fake')];
  const put = (name: string, text: string) => writeFileSync(join(fake, name), text);
  const took = (name: string) => (existsSync(join(fake, name)) ? readFileSync(join(fake, name), 'utf8') : '');
  if (like) cpSync(like, place, { recursive: true, preserveTimestamps: true });
  else {
    mkdirSync(fake, { recursive: true });
    for (const at of [app, engine]) {
      git(top, 'clone', '-q', '-c', 'core.autocrlf=false', join(source, basename(at)), at);
      git(at, 'checkout', '-q', '--detach', 'v1.4.0');
    }
    put('fails', '');
    put('memory', '16500000000');
    put('compose', '5.0.1');
    put('free', gb(200));
    put('points', 'From 2026-11-26T03:00:00.000Z to 2999-01-01T00:00:00.000Z');
  }
  return {
    place,
    app,
    engine,
    put,
    took,
    /** A stand-in in front of the usual one. */
    standIn: (name: string, text: string) => {
      put(name, `#!/bin/sh\n${text}\n`);
      chmodSync(join(fake, name), 0o755);
    },
    /** What Docker was asked, without the questions that change nothing. */
    asked: () =>
      took('asked')
        .split('\n')
        .filter((line) =>
          /^(up|run|--profile by-hand build|exec -T api node main.mjs (check|mail)|tag|image rm)/.test(line),
        )
        .map((line) => line.trim()),
    secrets: () => readFileSync(join(app, 'infra', '.env'), 'utf8'),
    log: () => readFileSync(join(app, 'infra', 'churngrid.log'), 'utf8'),
    releases: () => [release(app), release(engine)],
    unfinished: () => existsSync(join(app, 'infra', '.update')),
    run: (task: string, input = '', set: Record<string, string> = {}) =>
      new Promise<{ status: number | null; said: string }>((done) => {
        const path = [fake, bin, process.env.PATH].join(delimiter);
        const script = join(app, 'churngrid');
        // With a program behind it, the shell has to read the line
        const line = task.includes('|')
          ? ['-c', `sh "$0" ${task}`, script]
          : [script, ...task.split(' ').filter(Boolean)];
        const child = spawn(SH, line, {
          env: { ...process.env, ...set, FAKE: fake, PATH: path, MSYS_NO_PATHCONV: '1' },
        });
        let said = '';
        for (const stream of [child.stdout, child.stderr])
          stream.on('data', (text) => {
            said += text;
          });
        child.on('close', (status) => done({ status, said }));
        // It may stop before the last question
        child.stdin.on('error', () => {});
        child.stdin.end(input);
      }),
  };
}

describe.concurrent('./churngrid', () => {
  it('says what it can do, and refuses what it cannot', async () => {
    const { run, took } = machine();
    expect(await run('')).toMatchObject({ status: 0, said: expect.stringContaining('./churngrid install') });
    expect(await run('instal')).toMatchObject({ status: 2 });
    expect((await run('update v2.0.0')).said).toContain('takes nothing after it');
    expect(took('asked')).toBe('');
  });
});

describe.concurrent('a check of the machine', () => {
  it('finds nothing to say where all is well', async () => {
    const { status, said } = await machine().run('check');
    expect(said).not.toMatch(/look|TO FIX/);
    expect(said).toContain('ChurnGrid v1.4.0');
    expect(status).toBe(0);
  });
  it('names everything that is missing at once, and each with what to do', async () => {
    const { run, put, asked, engine } = machine();
    put('memory', '4000000000');
    put('compose', '2.23.3');
    put('free', gb(5));
    put('taken', 'LISTEN');
    rmSync(engine, { recursive: true, force: true });
    const { status, said } = await run('install', ANSWERS);
    expect(status).toBe(1);
    const lines = said.split('\n').filter((line) => line.startsWith('  TO FIX'));
    expect(lines).toHaveLength(6);
    expect(lines.join()).toMatch(/engine.*2\.24.*4 GB.*16.*5 GB.*50.*Port 80.*Port 443/);
    expect(said).toContain('Nothing was changed');
    expect(asked()).toEqual([]);
  });
  it.each([
    ['permission denied while trying to connect', 'usermod -aG docker'],
    ['Cannot connect to the Docker daemon', 'systemctl enable --now docker'],
  ])('knows what "%s" means, and looks at the rest all the same', async (why, what) => {
    const { run, put, standIn } = machine();
    // Older ones end well with --format, and leave the answer empty
    standIn('docker', `case "$*" in *--format*) echo ;; *) echo '${why}' >&2; exit 1 ;; esac`);
    put('taken', 'LISTEN');
    const { status, said } = await run('check');
    expect(status).toBe(1);
    expect(said).toContain(what);
    expect(said).toContain('Port 443 is taken');
    expect(said).not.toContain('GB');
  });
  it('does not take an engine of another release', async () => {
    const { run, engine } = machine();
    git(engine, 'checkout', '-q', 'v1.10.0');
    const { status, said } = await run('install', ANSWERS);
    expect(status).toBe(1);
    expect(said).toContain('git -C ../churngrid-engine checkout v1.4.0');
  });
  it('never says how to let everybody read the keys', async () => {
    const { run, standIn } = machine();
    standIn('find', '');
    const { said } = await run('check');
    expect(said).toMatch(/could not read these files.*! -name '\.env\*'.*chmod/);
  });
  it('looks at the ports in the settings, also when they name an address', async () => {
    const { run, app, standIn } = machine();
    writeFileSync(join(app, 'infra', '.env'), 'CHURNGRID_HTTP_PORT=127.0.0.1:8080\n');
    standIn('ss', 'case "$*" in *:8080) echo LISTEN ;; esac');
    const { said } = await run('check');
    expect(said).toContain('Port 8080 is taken');
    expect(said).toContain('Port 443 is free');
  });
  it('lets a machine that is only small go on', async () => {
    const { run, put } = machine();
    put('memory', '8200000000');
    put('free', gb(30));
    const { status, said } = await run('check');
    expect(status).toBe(0);
    expect(said.match(/ look {5}/g)).toHaveLength(2);
  });
});

describe.concurrent('an installation', () => {
  it('asks two questions, and then does everything in order', async () => {
    const { run, asked, secrets, put } = machine();
    const { status, said } = await run('install', ANSWERS);
    expect(said).toContain('ChurnGrid v1.4.0 runs at https://churngrid.example');
    expect(status).toBe(0);
    expect(secrets()).toContain(`CHURNGRID_BACKUP_FOLDER='${FOLDER}'`);
    expect(asked().filter((line) => !/^run --rm --(mount|user)/.test(line))).toEqual([
      '--profile by-hand build v1.4.0',
      'up -d --wait --wait-timeout 300 --no-build postgres storage v1.4.0',
      'run --rm -T --no-deps prepare v1.4.0',
      'up -d --wait --wait-timeout 300 --no-build --no-deps console api engine reader guard v1.4.0',
      'up -d --no-build --no-deps --remove-orphans worker backup v1.4.0',
      // Nobody can reach it before it has an Owner
      'run --rm -T --no-deps first-owner v1.4.0',
      'run --rm --no-deps first-owner v1.4.0',
      'up -d --no-build --no-deps --force-recreate front v1.4.0',
      'exec -T api node main.mjs check v1.4.0',
      'exec -T api node main.mjs check v1.4.0',
    ]);
    put('owner', '');
    expect(await run('install')).toMatchObject({ status: 0, said: expect.not.stringContaining('the first Owner') });
    expect(asked().filter((line) => line.startsWith('run --rm --no-deps first-owner'))).toHaveLength(1);
  });
  it('says no secret aloud, and writes none into its log', async () => {
    const { run, secrets, log, took } = machine();
    const { said } = await run('install', ANSWERS);
    const values = secrets()
      .split('\n')
      .filter((line) => /^CHURNGRID_(?!ADDRESS|BACKUP_FOLDER)/.test(line))
      .map((line) => line.slice(line.indexOf('=') + 1));
    expect(values).toHaveLength(10);
    const written = said + log() + took('asked');
    expect(values.filter((value) => written.includes(value))).toEqual([]);
  });
  it('asks again until an answer can be used', async () => {
    const { run, put } = machine();
    put('full', '');
    const wrong = `churngrid.example\n${ADDRESS}:8443\n${ADDRESS}/app\n${ADDRESS}/\nbackups\n/backups\n/usr/o'brien\n/usr/a\\b\n/not/there\n${FOLDER}\n`;
    const { status, said } = await run('install', `${wrong}${FOLDER}\nno\nSaved\n`);
    expect(status).toBe(0);
    expect(said.match(/Enter an address/g)).toHaveLength(3);
    for (const words of ['full path', 'without an apostrophe', '/not is not there', 'something in that folder already'])
      expect(said).toContain(words);
    expect(said.match(/Type saved/g)).toHaveLength(2);
  });
  it('warns of a folder on the same disk, and takes no for an answer', async () => {
    const { run, standIn } = machine();
    standIn('df', `echo Filesystem; echo "/dev/a 0 0 ${gb(200)} 0% /"`);
    const { status, said } = await run('install', `${ADDRESS}\n${FOLDER}\nno\n${FOLDER}\nyes\nsaved\n`);
    expect(said.match(/disk of this machine/g)).toHaveLength(2);
    expect(status).toBe(0);
  });
  it('wants a folder inside a disk or share, and not the disk itself', async () => {
    const { run, standIn } = machine();
    standIn(
      'df',
      `echo Filesystem; case $2 in /usr/bin) d=c ;; /usr*) d=b ;; *) d=a ;; esac; echo "/dev/$d 0 0 ${gb(200)} 0% /"`,
    );
    const { status, said } = await run('install', `${ADDRESS}\n/usr/bin\n${FOLDER}\nsaved\n`);
    expect(said).toContain('such as /usr/bin/churngrid');
    expect(status).toBe(0);
  });
  it('makes no new keys beside a database that is there', async () => {
    const { run, put, app } = machine();
    put('volume', '');
    const { status, said } = await run('install', ANSWERS);
    expect(status).toBe(1);
    expect(said).toContain('A lost key');
    expect(existsSync(join(app, 'infra', '.env'))).toBe(false);
  });
  it('does not start with settings that have no keys', async () => {
    const { run, app, asked } = machine();
    writeFileSync(join(app, 'infra', '.env'), 'CHURNGRID_HTTP_PORT=8080\n');
    const { status, said } = await run('install', ANSWERS);
    expect(status).toBe(1);
    expect(said).toContain('has no keys in it');
    expect(asked()).toEqual([]);
  });
  it.each([
    ['*build', 'the internet or the disk'],
    ['run*prepare', 'That did not start'],
    ['up*api*', 'That did not start'],
    ['*first-owner', 'There is no Owner yet'],
    ['up*front', 'The front door did not start'],
    ['*main.mjs check', 'Not every part works'],
    ['*nc -z*', 'nobody can open ChurnGrid'],
    ['*console:3000*', 'Pages: They do not answer'],
  ])('says what to do when "%s" fails, and goes on from there the next time', async (step, words) => {
    const { run, put, secrets } = machine();
    put('fails', `1 30 ${step}\n`);
    const first = await run('install', ANSWERS);
    expect(first.status).toBe(1);
    expect(first.said).toContain(words);
    expect(first.said).toContain('./churngrid install again');
    const made = secrets();
    put('fails', '');
    // As long as nothing depends on the keys, it asks once more whether they are safe
    expect((await run('install', 'saved\n')).status).toBe(0);
    expect(secrets()).toBe(made);
  });
  it('is done also when the name does not lead here yet', async () => {
    const { run, put } = machine();
    put('fails', '1 99 *api/health*\n');
    const { status, said } = await run('install', ANSWERS);
    expect(status).toBe(0);
    expect(said).toContain('cannot be opened from this machine yet');
  });
  it('goes on when the commit that runs has become a release since', async () => {
    const { run, put, app } = machine();
    await run('install', ANSWERS);
    put('release', git(app, 'rev-parse', '--short=12', 'HEAD'));
    expect(await run('install')).toMatchObject({ status: 0 });
  });
  it('is not the way to another release', async () => {
    const { run, put, app, engine } = machine();
    await run('install', ANSWERS);
    put('release', 'v1.4.0');
    for (const at of [app, engine]) git(at, 'checkout', '-q', 'v1.10.0');
    const { status, said } = await run('install');
    expect(status).toBe(1);
    expect(said).toContain('git checkout v1.4.0');
  });
});

describe('once it is installed', () => {
  let like: string;
  beforeAll(async () => {
    const { run, put, place } = machine();
    await run('install', ANSWERS);
    put('release', 'v1.4.0');
    put('owner', '');
    put('asked', '');
    like = place;
  });

  it.concurrent('takes over an installation from before there was this command', async () => {
    const { run, put, asked, secrets } = machine(like);
    put('before', '');
    const keys = secrets();
    for (const task of ['check', 'email', 'update'])
      expect(await run(task, 'yes\n')).toMatchObject({
        status: 1,
        said: expect.stringContaining('./churngrid install'),
      });
    // They would take the question for an order to start a second time
    expect(asked().filter((line) => line.includes('main.mjs'))).toEqual([]);
    expect(await run('install')).toMatchObject({ status: 0 });
    expect(secrets()).toBe(keys);
    expect(await run('check')).toMatchObject({ status: 0 });
  });
  it.concurrent('checks what it can while Docker does not answer', async () => {
    const { run, put } = machine(like);
    put('fails', '1 99 info\n');
    const { status, said } = await run('check');
    expect(status).toBe(1);
    expect(said).toContain('cannot be seen until Docker answers');
    // ChurnGrid itself may have them
    expect(said).not.toContain('Port 80');
  });

  it.concurrent('stops when the terminal has another value than the file, and does not say either', async () => {
    const { run, took, secrets } = machine(like);
    const other = {
      CHURNGRID_KEY: 'made-up-other',
      CHURNGRID_MAIL: '',
      CHURNGRID_ADDRESS: ADDRESS,
      CHURNGRID_TURN: 'x',
    };
    for (const task of ['install', 'update', 'restart api']) {
      const { status, said } = await run(task, 'yes\n', other);
      expect(status).toBe(1);
      // The address is the same, and the last one is none of Compose's. An empty one is as good as none
      expect(said).toContain('unset CHURNGRID_KEY\n');
      expect(said).not.toContain('made-up-other');
    }
    expect(took('asked')).toBe('');
    expect(secrets()).not.toContain('made-up-other');
  });

  describe.concurrent('email', () => {
    it('writes the settings, and tries them', async () => {
      const { run, asked, secrets, took } = machine(like);
      const { status, said } = await run('email', "mail.example\n\nharbour\np@ss:/#%'$x\nchurngrid@example.com\n");
      expect(said).toContain('Forgotten password');
      expect(status).toBe(0);
      expect(secrets()).toContain("\nCHURNGRID_MAIL='smtps://harbour:p%40ss%3A%2F%23%25%27%24x@mail.example:465'\n");
      expect(secrets()).toContain("\nCHURNGRID_MAIL_FROM='ChurnGrid <churngrid@example.com>'\n");
      expect(said + took('asked')).not.toContain('p@ss');
      // Again, in place of the ones from before
      await run('email', 'smtp.example\n587\n\nchurngrid@example.com\n');
      expect(secrets().match(/^CHURNGRID_MAIL=.*$/gm)).toEqual(["CHURNGRID_MAIL='smtp://smtp.example:587'"]);
      expect(asked().at(-1)).toMatch(/^exec -T api node main.mjs mail/);
    });
    it('asks again until an answer can be used', async () => {
      const { run, secrets } = machine(like);
      const { status, said } = await run(
        'email',
        'smtps://mail.example\nmail.example\n25\n587\n\nchurngrid\nchurngrid@example.com\n',
      );
      for (const words of ['Enter only the name', 'only 465 and 587', 'Enter one email address'])
        expect(said).toContain(words);
      expect(status).toBe(0);
      expect(secrets()).toContain("CHURNGRID_MAIL='smtp://mail.example:587'");
    });
    it('waits until the first Owner has come in, because then anybody could sign up', async () => {
      const { run, place, secrets } = machine(like);
      rmSync(join(place, 'fake', 'owner'));
      const before = secrets();
      const { status, said } = await run('email', 'mail.example\n\n\nchurngrid@example.com\n');
      expect(status).toBe(1);
      expect(said).toContain('Nobody has signed in here yet');
      expect(secrets()).toBe(before);
    });
    it('says so when the server refuses', async () => {
      const { run, put } = machine(like);
      put('fails', '1 1 *main.mjs mail\n');
      const { status, said } = await run('email', 'mail.example\n\n\nchurngrid@example.com\n');
      expect(status).toBe(1);
      expect(said).toContain('no email can be sent');
    });
  });

  describe.concurrent('a new release', () => {
    const OLD = ['v1.4.0', 'v1.4.0'];
    const starts = (asked: string[]) => asked.filter((line) => /^(up|run)/.test(line));

    it('goes one release on: builds, waits for a backup, changes the database, starts and checks', async () => {
      const { run, took, releases } = machine(like);
      const { status, said } = await run('update', 'yes\n');
      expect(said).toContain('From v1.4.0 to v1.10.0');
      expect(said).toContain('What is new in v1.10.0');
      // Not v2.0.0, which the engine does not have
      expect(said).toContain('After it: v1.11.0. ');
      expect(said).not.toContain('\u001b');
      expect(said).toContain('ChurnGrid v1.10.0 runs');
      expect(status).toBe(0);
      expect(releases()).toEqual(['v1.10.0', 'v1.10.0']);
      const all = took('asked').split('\n');
      const order = [
        'tag churngrid-api:latest churngrid-api:before',
        'by-hand build v1.10.0',
        'main.mjs points',
        'prepare v1.10.0',
        '--no-deps console api',
        'worker backup v1.10.0',
        'force-recreate front',
      ].map((words) => all.findIndex((line) => line.includes(words)));
      expect(order).toEqual([...order].sort((a, b) => a - b));
      expect(order).not.toContain(-1);
    });
    it('says so when there is none, and changes nothing without a yes', async () => {
      const { run, put, asked, releases, app, engine } = machine(like);
      expect(await run('update', 'no\n')).toMatchObject({
        status: 1,
        said: expect.stringContaining('Nothing was changed'),
      });
      expect(releases()).toEqual(OLD);
      for (const at of [app, engine]) git(at, 'checkout', '-q', 'v1.11.0');
      put('release', 'v1.11.0');
      put('asked', '');
      expect(await run('update')).toMatchObject({
        status: 0,
        said: expect.stringContaining('ChurnGrid is at v1.11.0. There is no newer release'),
      });
      expect(asked()).toEqual([]);
      git(engine, 'remote', 'remove', 'origin');
      expect((await run('update')).said).toContain('does not know where it came from');
    });
    it('lets nobody else begin meanwhile', async () => {
      const { run, standIn, took } = machine(like);
      const docker = `exec "${bin.replaceAll('\\', '/')}/docker" "$@"`;
      standIn(
        'docker',
        `case "$*" in *by-hand\\ build) for task in install update back email; do ./churngrid $task; done >"$FAKE/others" 2>&1 ;; esac\n${docker}`,
      );
      expect((await run('update', 'yes\n')).status).toBe(0);
      expect(took('others').match(/under way in another terminal/g)).toHaveLength(4);
    });
    it('does not begin when somebody else was quicker to say yes', async () => {
      const { run, standIn, releases, took } = machine(like);
      // The last thing before the question, and only for the first of the two
      standIn(
        'df',
        `[ -e "$FAKE/quick" ] || { : >"$FAKE/quick"; echo yes | ./churngrid update >"$FAKE/others" 2>&1; }\necho Filesystem; echo "/dev/a 0 0 ${gb(200)} 0% /"`,
      );
      const { status, said } = await run('update', 'yes\n');
      expect(took('others')).toContain('ChurnGrid v1.10.0 runs');
      expect(status).toBe(1);
      expect(said).toContain('Somebody has moved it to another release meanwhile');
      expect(releases()).toEqual(['v1.10.0', 'v1.10.0']);
      expect((await run('back', 'yes\n')).said).toContain('ChurnGrid v1.4.0 runs');
    });
    it.each<[string, (m: ReturnType<typeof machine>) => void, string]>([
      ['a part that does not work', (m) => m.put('fails', '1 9 *main.mjs check\n'), 'Not every part works'],
      ['pages that do not answer', (m) => m.put('fails', '1 9 *console:3000*\n'), 'Pages: They do not answer'],
      ['backups that are not well', (m) => m.put('fails', '1 9 *main.mjs health\n'), 'backups are not well'],
      ['a disk that is nearly full', (m) => m.put('free', gb(3)), 'Only 3 GB'],
      ['files that were changed', (m) => writeFileSync(join(m.app, 'infra', 'Caddyfile'), 'x'), 'changed files'],
      ['files of another release than what runs', (m) => m.put('release', 'v1.3.0'), 'ChurnGrid runs v1.3.0'],
    ])('stops before it begins for %s', async (_, make, words) => {
      const m = machine(like);
      make(m);
      const { status, said } = await m.run('update', 'yes\n');
      expect(status).toBe(1);
      expect(said).toContain(words);
      expect(said).toMatch(/othing was changed/);
      expect(m.releases()).toEqual(OLD);
      expect(m.asked().filter((line) => !line.startsWith('exec'))).toEqual([]);
    });

    it.each([
      ['the build', '*build', 'v1.10.0 could not be built'],
      ['a new setting', 'config -q', 'needs a setting'],
    ])('goes back without touching what runs when %s is the matter', async (_, step, words) => {
      const { run, put, asked, releases, unfinished } = machine(like);
      put('fails', `1 1 ${step}\n`);
      const { status, said } = await run('update', 'yes\n');
      expect(status).toBe(1);
      expect(said).toContain(words);
      expect(said).toContain('v1.4.0 runs as before, and nothing was lost');
      expect(releases()).toEqual(OLD);
      expect(starts(asked())).toEqual([]);
      expect(asked()).toContain('tag churngrid-api:before churngrid-api:latest v1.4.0');
      expect(unfinished()).toBe(false);
    });
    it('waits for a backup from after it began, and touches nothing when none comes', async () => {
      const { run, put, asked, releases } = machine(like);
      put('points', 'From 2026-11-26T03:00:00.000Z to 2026-12-01T00:00:00.000Z');
      const { status, said } = await run('update', 'yes\n');
      expect(status).toBe(1);
      expect(said).toContain('No backup came');
      expect(starts(asked())).toEqual([]);
      expect(releases()).toEqual(OLD);
    });
    it.each([
      ['a broken change to the database', '1 1 run*prepare'],
      ['a program that does not start', '1 1 up*api*'],
      // The first check comes before the update
      ['a part that does not work afterwards', '2 31 *main.mjs check'],
      ['pages that do not answer afterwards', '2 31 *console:3000*'],
      ['a front door that does not open afterwards', '1 1 up*front'],
    ])('starts the release from before again after %s', async (_, fails) => {
      const { run, put, asked, took, releases, unfinished, log } = machine(like);
      put('fails', `${fails}\n`);
      const { status, said } = await run('update', 'yes\n');
      expect(status).toBe(1);
      expect(said).toContain('v1.4.0 runs as before, and nothing was lost');
      expect(releases()).toEqual(OLD);
      const back = asked().slice(asked().indexOf('tag churngrid-backup:before churngrid-backup:latest v1.4.0'));
      // All of the programs, and the database keeps its changes
      expect(starts(back).map((line) => line.split(' ')[0])).toEqual(['up', 'up', 'up', 'up']);
      expect(unfinished()).toBe(false);
      expect(log()).toContain('What the programs of v1.10.0 wrote');
      // The database writes down what is in it
      expect(took('asked')).toMatch(/^logs (?!.*postgres).* api /m);
    });
    it('goes back when somebody stops it half way', async () => {
      const { run, standIn, releases, unfinished } = machine(like);
      const docker = `exec "${bin.replaceAll('\\', '/')}/docker" "$@"`;
      standIn('docker', `case "$*" in *--no-deps\\ prepare) kill -TERM $PPID; exit 1 ;; esac\n${docker}`);
      const { status, said } = await run('update', 'yes\n');
      expect(status).toBe(1);
      expect(said).toContain('v1.4.0 runs as before, and nothing was lost');
      expect(releases()).toEqual(OLD);
      expect(unfinished()).toBe(false);
    });
    it('goes back also when what it says goes nowhere', async () => {
      const { run, put, releases, unfinished } = machine(like);
      put('fails', '1 1 run*prepare\n');
      // `sed` ends after the first line, as a program behind it does on Ctrl+C
      expect((await run('update | sed 1q', 'yes\n')).said).toContain('From v1.4.0');
      expect(releases()).toEqual(OLD);
      expect(unfinished()).toBe(false);
    });
    it('says so when going back fails too, and can be told to try again', async () => {
      const { run, put, unfinished } = machine(like);
      put('fails', '1 2 up*api*\n');
      const { status, said } = await run('update', 'yes\n');
      expect(status).toBe(1);
      expect(said).toContain('Going back did not work either');
      expect((await run('update', 'yes\n')).said).toContain('cut off half way');
      const again = await run('install');
      expect(again.said).toContain('cut off half way');
      expect(again.said).not.toMatch(/cmdline|another release/);
      expect(await run('check')).toMatchObject({ status: 1, said: expect.stringContaining('cut off half way') });
      expect(await run('back', 'yes\n')).toMatchObject({
        status: 0,
        said: expect.stringContaining('ChurnGrid v1.4.0 runs'),
      });
      expect(unfinished()).toBe(false);
    });
    it('goes back by hand once', async () => {
      const { run, releases } = machine(like);
      expect((await run('back')).said).toContain('nothing to go back to');
      await run('update', 'yes\n');
      expect((await run('back', 'no\n')).said).toContain('Nothing was changed');
      expect(await run('back', 'yes\n')).toMatchObject({
        status: 0,
        said: expect.stringContaining('ChurnGrid v1.4.0 runs'),
      });
      expect(releases()).toEqual(OLD);
      expect((await run('back', 'yes\n')).status).toBe(1);
    });
    it('can be told again to go back when that failed', async () => {
      const { run, put, took, standIn, app, log, releases, unfinished } = machine(like);
      await run('update', 'yes\n');
      put('fails', '1 1 up*api*\n');
      const { status, said } = await run('back', 'yes\n');
      expect(status).toBe(1);
      expect(said).toContain('Give ./churngrid back again');
      expect((await run('email')).said).toContain('cut off half way');
      const before = log();
      expect(before).toContain('made-up failure');
      const docker = `exec "${bin.replaceAll('\\', '/')}/docker" "$@"`;
      standIn('docker', `case "$*" in *up*api*) ./churngrid back >"$FAKE/others" 2>&1 ;; esac\n${docker}`);
      writeFileSync(join(app, 'infra', 'Caddyfile'), 'mine\n');
      expect((await run('back', 'yes\n')).status).toBe(0);
      expect(log()).toContain('+mine');
      // Two at once would take the ground from under each other
      expect(took('others')).toContain('under way in another terminal');
      // For whoever helps, also after another try
      expect(readFileSync(join(app, 'infra', 'churngrid.log.1'), 'utf8')).toBe(before);
      expect(releases()).toEqual(OLD);
      expect(unfinished()).toBe(false);
    });
    it('builds the release from before again if somebody cleared it away', async () => {
      const { run, put, asked } = machine(like);
      await run('update', 'yes\n');
      put('asked', '');
      put('fails', '1 9 tag*:before*\n');
      expect((await run('back', 'yes\n')).status).toBe(0);
      expect(asked()).toContain('--profile by-hand build v1.4.0');
    });
    it('does not go back from files that are of something else by now', async () => {
      const { run, app } = machine(like);
      await run('update', 'yes\n');
      git(app, 'checkout', '-q', 'v1.11.0');
      expect((await run('back', 'yes\n')).said).toContain('no longer those of v1.10.0');
    });
  });
});
