/**
 * Downloads the images of the servers in `containers.ts` that this computer does not have yet. That can take minutes, so
 * it has a limit of its own and says what it does. The commands that need them run this first:
 * `node packages/testing/src/images.ts postgres objects`, or without names for all that `pnpm check` uses.
 */
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';

export const IMAGES = {
  postgres: 'postgres:18-alpine@sha256:8b91ad9fee480dd9c050dd82285299bd6922db2a7cf19afb00fdb936ec561ce5',
  postgres13: 'postgres:13-alpine',
  mysql: 'mysql:8.4@sha256:40cbe63f35f4ebcf8261d4bf3eceabce8a7d0043fef38b36315206a0c91a60ea',
  mariadb: 'mariadb:11.4@sha256:a106fece95d9c406df814614fb6c7922df0687a04b38810c794223e12758eca0',
  objects: 'chrislusf/seaweedfs@sha256:99e4fa17c0e5e449e75faa67957a6216b4c342f9c5ab868474c25d5f028c3aef',
  vault: 'hashicorp/vault:1.21',
  sqlserver:
    'mcr.microsoft.com/mssql/server:2022-latest@sha256:aa8b3d8c1fcfbc2613c30c9f47df4cdb83cca7d1af3793809be23d9268dc8aff',
} as const;

/** Runs `docker` and gives back what it said. `input` goes to it, and after `limit` it is stopped. */
export const dockerWith = ({ input = '', limit }: { input?: string; limit?: number }, ...args: string[]) =>
  new Promise<{ ok: boolean; said: string }>((done, fail) => {
    const child = spawn('docker', args, { windowsHide: true, timeout: limit });
    let said = '';
    for (const stream of [child.stdout, child.stderr])
      stream.on('data', (text) => {
        said += text;
      });
    child.on('error', fail);
    child.on('close', (status) => done({ ok: status === 0, said: said.trim() }));
    child.stdin.end(input);
  });

const LIMIT = 20 * 60_000;
export async function fetchImages(images: readonly string[], limit = LIMIT): Promise<void> {
  await Promise.all(
    images.map(async (image) => {
      if ((await dockerWith({}, 'image', 'inspect', '--format', '{{.Id}}', image)).ok) return;
      const name = image.split('@')[0];
      process.stderr.write(`Downloading ${name}. This happens once, and can take some minutes.\n`);
      const { ok, said } = await dockerWith({ limit }, 'pull', '--quiet', image);
      if (!ok) throw new Error(`${name} could not be downloaded. ${said.slice(-400) || 'It took too long.'}`);
    }),
  );
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const { sqlserver: _, ...usual } = IMAGES;
  const names = process.argv.slice(2) as (keyof typeof IMAGES)[];
  await fetchImages(names.length > 0 ? names.map((name) => IMAGES[name]) : Object.values(usual)).catch((e: Error) => {
    process.stderr.write(`${e.message}\n`);
    process.exit(1);
  });
}
