// Stands in for the `docker` command: node runs this first, before it would look at what it was asked. What it was asked
// is written to a file beside it, and "downloaded" and "started" are files too.
import { appendFileSync, existsSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';

const folder = process.env.STAND_IN;
// The tests run in node as well, and only the copy of it that is called docker is the stand-in
if (folder && basename(process.execPath).startsWith('docker')) {
  const asked = process.argv.slice(1).map((word) => basename(word));
  const [what] = asked;
  appendFileSync(join(folder, 'asked'), `${asked.slice(0, 2).join(' ')}\n`);
  const [image, server] = [join(folder, 'image'), join(folder, 'server')];
  const end = (status, said = '') => {
    process.stdout.write(said);
    process.exit(status);
  };
  if (what === 'image') end(existsSync(image) ? 0 : 1);
  if (what === 'pull') {
    if (process.env.STAND_IN_PULL === 'refused') end(1, 'no such host');
    if (process.env.STAND_IN_PULL === 'endless') await new Promise((done) => setTimeout(done, 60_000));
    writeFileSync(image, '');
    end(0);
  }
  if (what === 'port') end(existsSync(server) ? 0 : 1, '127.0.0.1:41234');
  if (what === 'run') {
    if (!existsSync(image)) end(1, 'started without its image');
    writeFileSync(server, '');
  }
  end(0);
}
