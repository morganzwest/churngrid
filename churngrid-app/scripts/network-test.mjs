// Starts a whole installation with throwaway secrets, then tries to break out of its networks from the inside.
// Everything it makes has its own name, and is removed at the end.
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { makeTokenKeys, TokenMaker } from '../packages/tokens/src/index.ts';

const name = `churngrid-nettest-${process.pid}`;
const secret = () => randomBytes(24).toString('base64url');
const keys = makeTokenKeys();
const env = {
  ...process.env,
  CHURNGRID_NAME: name,
  CHURNGRID_ADMIN_PASSWORD: secret(),
  CHURNGRID_OWNER_PASSWORD: secret(),
  CHURNGRID_APP_PASSWORD: secret(),
  CHURNGRID_PRIVACY_PASSWORD: secret(),
  CHURNGRID_S3_SECRET: secret(),
  CHURNGRID_KEY: randomBytes(32).toString('base64'),
  CHURNGRID_TOKEN_PRIVATE_KEY: keys.privateKey,
  CHURNGRID_TOKEN_PUBLIC_KEY: keys.publicKey,
};
const run = (args, input) =>
  new Promise((done) => {
    let output = '';
    const child = spawn('docker', ['compose', '-f', 'infra/compose.yml', ...args], { env });
    for (const stream of [child.stdout, child.stderr])
      stream.on('data', (text) => {
        output += text;
      });
    child.on('close', (status) => done({ ok: status === 0, output: output.trim() }));
    child.stdin.end(input ?? '');
  });

const python = (service, code) => run(['exec', '-T', service, 'python', '-'], code);
/** Says "open" or why not. A refusal and a silence both count as closed. */
const reach = async (service, host, port) => {
  const { output } = await python(
    service,
    `import socket\ntry:\n    socket.create_connection(("${host}", ${port}), 3).close()\n    print("open")\nexcept OSError as e:\n    print(type(e).__name__)`,
  );
  return output;
};
const token = new TokenMaker(keys.privateKey);
const passage = (host, port, use = 'web') => token.passage({ org: null, job: null, use, host, port }, 60);
const throughGuard = async (host, port, pass) => {
  const { output } = await python(
    'reader',
    `import socket\ns = socket.create_connection(("guard", 8080), 5)\ns.settimeout(15)\ns.sendall(b"CONNECT ${host}:${port} HTTP/1.1\\r\\nHost: x\\r\\nProxy-Authorization: Bearer ${pass}\\r\\n\\r\\n")\nprint(s.recv(300).decode().split("\\r\\n")[:2])`,
  );
  return output;
};

const closed = (got) => got !== 'open' && !got.includes('Traceback');
const open = (got) => got === 'open';
const tests = {
  'the engine cannot reach the internet by address': [() => reach('engine', '1.1.1.1', 443), closed],
  'the engine cannot reach the internet by IPv6': [() => reach('engine', '2606:4700:4700::1111', 443), closed],
  'the engine cannot look up a name outside': [() => reach('engine', 'example.com', 443), closed],
  'the engine cannot reach cloud metadata': [() => reach('engine', '169.254.169.254', 80), closed],
  'the engine cannot reach this computer': [() => reach('engine', 'host.docker.internal', 80), closed],
  'the engine cannot see the database': [() => reach('engine', 'postgres', 5432), closed],
  'the engine cannot see the reader': [() => reach('engine', 'reader', 8000), closed],
  'the engine cannot see the guard': [() => reach('engine', 'guard', 8080), closed],
  'the engine can reach storage': [() => reach('engine', 'storage', 8333), open],
  'the engine reaches no other part of storage': [
    async () => (await Promise.all([9333, 8888, 8080, 18888].map((p) => reach('engine', 'storage', p)))).join(' '),
    (got) => !got.includes('open'),
  ],
  'storage lists nothing without a key': [
    async () =>
      (
        await python(
          'engine',
          `import urllib.request, urllib.error\nfor path in ("", "churngrid-files", "churngrid-anchors"):\n    try:\n        print(urllib.request.urlopen("http://storage:8333/" + path, timeout=5).status)\n    except urllib.error.HTTPError as e:\n        print(e.code)`,
        )
      ).output.replace(/\s+/g, ' '),
    (got) => got === '403 403 403',
  ],
  'the reader cannot reach the internet directly': [() => reach('reader', '1.1.1.1', 443), closed],
  'the reader cannot see the database': [() => reach('reader', 'postgres', 5432), closed],
  'the reader cannot see the engine': [() => reach('reader', 'engine', 8000), closed],
  'the guard refuses without a token': [
    () => throughGuard('example.com', 443, 'none'),
    (got) => got.includes('token-refused'),
  ],
  'the guard does not lead back inside': [
    () => throughGuard('storage', 8333, passage('storage', 8333, 'storage')),
    (got) => got.includes('address-refused'),
  ],
  'the guard does not lead to cloud metadata': [
    () => throughGuard('169.254.169.254', 443, passage('169.254.169.254', 443)),
    (got) => got.includes('address-refused'),
  ],
  'the guard leads outside with the right token (needs the internet)': [
    () => throughGuard('example.com', 443, passage('example.com', 443)),
    (got) => got.includes('200 Connected'),
  ],
  'nothing runs as root or can write to its own program': [
    async () =>
      (
        await Promise.all(
          ['engine', 'reader'].map((s) =>
            python(
              s,
              `import os\nprint(os.getuid())\ntry:\n    open("/env/x", "w")\nexcept OSError as e:\n    print(e.errno)`,
            ),
          ),
        )
      )
        .map((r) => r.output.replace(/\s+/g, ' '))
        .join(' '),
    (got) => /^10001 (13|30) 10001 (13|30)$/.test(got),
  ],
  'a job that wants too much memory is stopped by the kernel': [
    async () =>
      (
        await python(
          'engine',
          `import subprocess, sys\ncode = "from churngrid_service.work import limit; limit(300*1024**2, 20); x = bytearray(400*1024**2)"\nprint(subprocess.run([sys.executable, "-c", code], capture_output=True, text=True).stderr.strip().splitlines()[-1])`,
        )
      ).output,
    (got) => got === 'MemoryError',
  ],
  'the worker anchored the audit chains': [
    async () => {
      for (let i = 0; i < 20; i++) {
        const { output } = await run([
          'exec',
          '-T',
          'postgres',
          'psql',
          '-U',
          'postgres',
          '-d',
          'churngrid',
          '-Atc',
          'select name from churngrid.schedules where last_ok_at is not null order by name',
        ]);
        if (output.split('\n').length === 2) return output.replace('\n', ' ');
        await new Promise((r) => setTimeout(r, 500));
      }
      return (await run(['logs', 'worker'])).output.slice(-1500);
    },
    (got) => got === 'anchor-audit wrap-keys',
  ],
};

const started = Date.now();
let failed = 0;
try {
  const built = await run(['build', '--quiet']);
  if (!built.ok) throw new Error(built.output.slice(-4000));
  console.log(`Images built in ${((Date.now() - started) / 1000).toFixed(0)}s`);
  const up = await run(['up', '-d', '--wait', 'worker', 'engine', 'reader', 'guard', 'postgres', 'storage']);
  // `--wait` also reports the one that is meant to finish
  const state = await run(['ps', '-a', '--format', '{{.Service}} {{.State}} {{.ExitCode}}']);
  if (/exited [^0]|restarting/.test(state.output))
    throw new Error(`${up.output.slice(-2000)}\n${state.output}\n${(await run(['logs', '--tail', '30'])).output}`);
  console.log(`Running after ${((Date.now() - started) / 1000).toFixed(0)}s`);
  const results = await Promise.all(
    Object.entries(tests).map(async ([what, [get, good]]) => ({ what, got: await get(), good })),
  );
  for (const { what, got, good } of results) {
    const ok = good(got);
    if (!ok) failed++;
    console.log(`${ok ? 'ok    ' : 'FAILED'} ${what}${ok ? '' : `: ${got}`}`);
  }
} catch (error) {
  failed++;
  console.error(String(error.message ?? error));
} finally {
  await run(['down', '--volumes', '--rmi', 'local', '--timeout', '1']);
}
console.log(`\n${failed ? `${failed} failed` : 'All passed'} in ${((Date.now() - started) / 1000).toFixed(0)}s`);
process.exit(failed ? 1 : 0);
