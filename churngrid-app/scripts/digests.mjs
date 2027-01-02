// An image that is named in several files is the same one in each: the same tag and the same digest. Dependabot changes
// the Dockerfiles and the compose files apart from each other, and never the images of the tests.
import { spawnSync } from 'node:child_process';

const PINNED = '[a-z0-9][a-z0-9./_-]*(:[A-Za-z0-9._-]+)?@sha256:[0-9a-f]{64}';
// With what is not committed yet, but without what git ignores
const { stdout, stderr } = spawnSync('git', ['grep', '--untracked', '-noIE', '-e', PINNED], { encoding: 'utf8' });
const images = new Map();
for (const [, place, pinned, name] of (stdout ?? '').matchAll(/^(.+?:\d+):(([^:@\n]+).*)$/gm)) {
  const versions = images.get(name) ?? images.set(name, new Map()).get(name);
  versions.set(pinned, [...(versions.get(pinned) ?? []), place]);
}
if (images.size === 0) {
  console.error(`No image with a digest was found, so this looked in the wrong place. ${stderr ?? ''}`);
  process.exit(1);
}
const differing = [...images].filter(([, versions]) => versions.size > 1);
for (const [name, versions] of differing) {
  console.error(`${name} has to be the same in every file that names it:`);
  for (const [pinned, places] of versions) console.error(`  ${pinned}\n    in ${places.join(', ')}`);
}
if (differing.length > 0) process.exit(1);
console.log(`${images.size} images, each the same wherever it is named`);
