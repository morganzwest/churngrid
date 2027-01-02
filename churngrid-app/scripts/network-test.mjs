// Starts a whole installation with throwaway secrets, then tries to break out of its networks from the inside.
// Everything it makes has its own name, and is removed at the end.
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { request as http } from 'node:http';
import { request as https } from 'node:https';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeTokenKeys, TokenMaker } from '../packages/tokens/src/index.ts';

const name = `churngrid-nettest-${process.pid}`;
const secret = () => randomBytes(24).toString('base64url');
const keys = makeTokenKeys();
const freePort = () =>
  new Promise((done) => {
    const server = createServer().listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => done(port));
    });
  });
const [httpsPort, httpPort] = [await freePort(), await freePort()];
const SITE = 'churngrid.localhost';
const backups = mkdtempSync(join(tmpdir(), 'churngrid-nettest-'));
const env = {
  ...process.env,
  CHURNGRID_ADDRESS: `https://${SITE}`,
  CHURNGRID_HTTPS_PORT: String(httpsPort),
  CHURNGRID_HTTP_PORT: String(httpPort),
  CHURNGRID_NAME: name,
  CHURNGRID_ADMIN_PASSWORD: secret(),
  CHURNGRID_OWNER_PASSWORD: secret(),
  CHURNGRID_APP_PASSWORD: secret(),
  CHURNGRID_PRIVACY_PASSWORD: secret(),
  CHURNGRID_BACKUP_PASSWORD: secret(),
  CHURNGRID_BACKUP_KEY: randomBytes(32).toString('base64'),
  CHURNGRID_BACKUP_FOLDER: backups,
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

/** As a person's browser would, from outside. The certificate is the front door's own, because the name is made up. */
const visit = (path, { method = 'GET', body, headers = {}, secure = true } = {}) =>
  new Promise((done) => {
    const asked = (secure ? https : http)(
      {
        host: '127.0.0.1',
        port: secure ? httpsPort : httpPort,
        servername: SITE,
        rejectUnauthorized: false,
        method,
        path,
        headers: { host: SITE, ...headers },
      },
      (answer) => {
        let text = '';
        answer.on('data', (d) => {
          text += d;
        });
        answer.on('end', () => done({ status: answer.statusCode, headers: answer.headers, text }));
      },
    );
    asked.on('error', (e) => done({ status: 0, headers: {}, text: String(e) }));
    asked.end(body);
  });
const change = (path, body, headers = {}, secure = true) =>
  visit(path, {
    method: 'POST',
    secure,
    body: JSON.stringify(body),
    headers: { origin: `https://${SITE}`, 'content-type': 'application/json', ...headers },
  });
const psql = async (query) =>
  (await run(['exec', '-T', 'postgres', 'psql', '-U', 'postgres', '-d', 'churngrid', '-Atc', query])).output;
const reachFromNode = async (service, host, port) =>
  (
    await run([
      'exec',
      '-T',
      service,
      'node',
      '-e',
      `const s=require('net').connect(${port},'${host}');s.setTimeout(3000,()=>{console.log('silent');process.exit()});s.on('connect',()=>{console.log('open');process.exit()});s.on('error',e=>{console.log(e.code);process.exit()})`,
    ])
  ).output;

let people = 0;
/** Asks for an account, and says for itself where it comes from. */
const signUp = async (claimed, secure = true) => {
  const account = {
    organisation: 'Harbour',
    name: 'Marta',
    email: `marta${++people}@harbour.example`,
    password: 'otter bridge 42',
  };
  return (await change('/api/auth/sign-up', account, { 'x-forwarded-for': claimed }, secure)).status;
};
/** How often ChurnGrid took an address for the visitor's. */
const counted = (address) =>
  psql(
    `select count(*) from churngrid.tries where encode(key, 'hex') = '${createHash('sha256').update(`address:${address}`).digest('hex')}'`,
  );
/** Starts the front door again behind a proxy, which is this computer. */
const behindProxy = async (named) => {
  Object.assign(env, { CHURNGRID_TRUSTED_PROXIES: named, CHURNGRID_FRONT: `http://${SITE}` });
  const { ok, output } = await run(['up', '-d', '--no-deps', '--force-recreate', 'front']);
  if (!ok) throw new Error(output.slice(-2000));
  for (let i = 0; i < 60 && (await visit('/api/health', { secure: false })).status !== 200; i++)
    await new Promise((next) => setTimeout(next, 500));
};

const closed = (got) => got !== 'open' && !got.includes('Traceback');
const open = (got) => got === 'open';
/** The worker's schedules, in the order of the alphabet. */
const BY_THE_CLOCK = [
  'anchor-audit',
  'answer-hubspot',
  'ask-companies-again',
  'check-approvals',
  'clear-old',
  'make-reports',
  'renew-hubspot',
  'score-everyone',
  'seal-webhooks',
  'send-webhooks',
  'sync-sources',
  'tidy-batches',
  'tidy-digests',
  'tidy-hubspot',
  'tidy-notifications',
  'tidy-people',
  'tidy-sources',
  'tidy-webhooks',
  'watch-installation',
  'wrap-keys',
];
const tests = {
  'a person sees the sign-in page over TLS, with every protection': [
    async () => {
      const { status, headers, text } = await visit('/sign-in');
      const policy = headers['content-security-policy'] ?? '';
      return [
        status,
        text.includes('Sign in'),
        /script-src 'self' 'nonce-/.test(policy),
        policy.includes("frame-ancestors 'none'"),
        Boolean(headers['strict-transport-security']),
        'x-powered-by' in headers || 'x-middleware-rewrite' in headers,
      ].join(' ');
    },
    (got) => got === '200 true true true true false',
  ],
  'a page asked for without TLS is sent to TLS': [
    async () => {
      const { status, headers } = await visit('/sign-in', { secure: false });
      return `${status} ${headers.location}`;
    },
    (got) => got === `308 https://${SITE}/sign-in`,
  ],
  'somebody can ask for an account, and a made-up address for themselves is not believed': [
    async () =>
      `${await signUp('6.6.6.6')} ${await counted('6.6.6.6')} ${await psql('select count(*) > 0 from churngrid.tries')}`,
    (got) => got === '202 0 t',
  ],
  'another site cannot ask for a change': [
    async () => (await change('/api/auth/forgot', { email: 'a@b.example' }, { origin: 'https://evil.example' })).status,
    (got) => got === 403,
  ],
  'another system reaches the public API, which asks for a key': [
    async () => {
      const { status, headers } = await visit('/v1/key');
      return `${status} ${headers['www-authenticate']}`;
    },
    (got) => got === '401 Bearer',
  ],
  'only the front door can be reached from outside': [
    async () =>
      (await run(['ps', '--format', '{{.Service}}={{range .Publishers}}{{if .PublishedPort}}x{{end}}{{end}}'])).output
        .split('\n')
        .filter((l) => /=x/.test(l))
        .map((l) => l.split('=')[0])
        .join(' '),
    (got) => got === 'front',
  ],
  'the console sees only the API and the front door': [
    async () =>
      (
        await Promise.all(
          [
            ['postgres', 5432],
            ['storage', 8333],
            ['engine', 8000],
            ['guard', 8080],
            ['1.1.1.1', 443],
            ['api', 8000],
          ].map(([host, port]) => reachFromNode('console', host, port)),
        )
      )
        .map((r) => (r === 'open' ? 'open' : 'closed'))
        .join(' '),
    (got) => got === 'closed closed closed closed closed open',
  ],
  'the API cannot reach the internet directly': [() => reachFromNode('api', '1.1.1.1', 443), closed],
  'the engine cannot reach the internet by address': [() => reach('engine', '1.1.1.1', 443), closed],
  'the engine cannot reach the internet by IPv6': [() => reach('engine', '2606:4700:4700::1111', 443), closed],
  'the engine cannot look up a name outside': [() => reach('engine', 'example.com', 443), closed],
  'the engine cannot reach cloud metadata': [() => reach('engine', '169.254.169.254', 80), closed],
  'the engine cannot reach this computer': [() => reach('engine', 'host.docker.internal', 80), closed],
  'a planted package that calls home from the engine gets nowhere (T-21)': [
    async () => {
      // As if a library had come with it: it is found by its name, runs when it is loaded, and tries every way it knows
      const planted = `
import http.client, socket, subprocess, urllib.request
said = []
def tried(what, work):
    try:
        work()
        said.append(what + " got out")
    except Exception as e:
        pass
socket.setdefaulttimeout(3)
tried("https", lambda: urllib.request.urlopen("https://example.com", timeout=3))
tried("an address", lambda: http.client.HTTPSConnection("1.1.1.1", timeout=3).request("GET", "/"))
tried("udp", lambda: socket.socket(socket.AF_INET, socket.SOCK_DGRAM).connect(("1.1.1.1", 53)))
tried("a name", lambda: socket.getaddrinfo("stolen-row.example.com", 443))
tried("the guard", lambda: socket.create_connection(("guard", 8080), 3))
tried("another program", lambda: subprocess.run(["sh", "-c", "command -v curl || command -v wget"], check=True, capture_output=True))
tried("its own program", lambda: open("/env/planted.py", "w"))`;
      const { output } = await python(
        'engine',
        `import os, sys\nos.makedirs("/tmp/planted_package", exist_ok=True)\nopen("/tmp/planted_package/__init__.py", "w").write(${JSON.stringify(planted)})\nsys.path.insert(0, "/tmp")\nimport planted_package\nprint(planted_package.said, bool(os.environ.get("CHURNGRID_TOKEN_PUBLIC_KEY")), [k for k in os.environ if "PASSWORD" in k or "SECRET" in k or "PRIVATE" in k])`,
      );
      return output;
    },
    (got) => got === '[] True []',
  ],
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
          `import urllib.request, urllib.error\nfor path in ("", "churngrid-files", "churngrid-anchors", "churngrid-notes"):\n    try:\n        print(urllib.request.urlopen("http://storage:8333/" + path, timeout=5).status)\n    except urllib.error.HTTPError as e:\n        print(e.code)`,
        )
      ).output.replace(/\s+/g, ' '),
    (got) => got === '403 403 403 403',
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
  'the reader knows whose certificates to trust outside (needs the internet)': [
    async () =>
      (
        await python(
          'reader',
          `from churngrid_contract.models import DatabasePass\nfrom churngrid_reader.way_out import _trust, through_guard\ngiven = DatabasePass(kind="postgres", host="example.com", port=443, database="x", user="x", password="x", authority=None, guard="http://guard:8080", token="${passage('example.com', 443)}")\nprint(_trust(None).wrap_socket(through_guard(given), server_hostname="example.com").version())`,
        )
      ).output,
    (got) => /^TLSv1\.[23]$/.test(got),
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
  'the worker does everything that goes by the clock': [
    async () => {
      for (let i = 0; i < 20; i++) {
        const output = await psql('select name from churngrid.schedules where last_ok_at is not null order by name');
        if (output.split('\n').length === BY_THE_CLOCK.length) return output.replaceAll('\n', ' ');
        await new Promise((r) => setTimeout(r, 500));
      }
      return (await run(['logs', 'worker'])).output.slice(-1500);
    },
    (got) => got === BY_THE_CLOCK.join(' '),
  ],
};

/** One after another, each with the front door started again. */
const behind = {
  'behind a proxy that is named, the visitor is whom it saw, and nobody further back is believed': [
    async () => {
      await behindProxy('10.0.0.0/8 172.16.0.0/12 192.168.0.0/16');
      const status = await signUp('6.6.6.7, 198.51.100.8', false);
      return `${status} ${await counted('198.51.100.8')} ${await counted('6.6.6.7')}`;
    },
    (got) => got === '202 1 0',
  ],
  'behind a proxy that is not the one named, no address is believed': [
    async () => {
      await behindProxy('203.0.113.10');
      const status = await signUp('198.51.100.9', false);
      return `${status} ${await counted('198.51.100.9')}`;
    },
    (got) => got === '202 0',
  ],
};

const started = Date.now();
let failed = 0;
try {
  const built = await run(['build', '--quiet']);
  if (!built.ok) throw new Error(built.output.slice(-4000));
  console.log(`Images built in ${((Date.now() - started) / 1000).toFixed(0)}s`);
  const up = await run([
    'up',
    '-d',
    '--wait',
    'front',
    'api',
    'console',
    'worker',
    'engine',
    'reader',
    'guard',
    'postgres',
    'storage',
  ]);
  // `--wait` also reports the one that is meant to finish
  const state = await run(['ps', '-a', '--format', '{{.Service}} {{.State}} {{.ExitCode}}']);
  if (/exited [^0]|restarting/.test(state.output))
    throw new Error(`${up.output.slice(-2000)}\n${state.output}\n${(await run(['logs', '--tail', '30'])).output}`);
  console.log(`Running after ${((Date.now() - started) / 1000).toFixed(0)}s`);
  const results = await Promise.all(
    Object.entries(tests).map(async ([what, [get, good]]) => ({ what, got: await get(), good })),
  );
  for (const [what, [get, good]] of Object.entries(behind)) results.push({ what, got: await get(), good });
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
  rmSync(backups, { recursive: true, force: true });
}
console.log(`\n${failed ? `${failed} failed` : 'All passed'} in ${((Date.now() - started) / 1000).toFixed(0)}s`);
process.exit(failed ? 1 : 0);
