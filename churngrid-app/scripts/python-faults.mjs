// Known faults in the Python packages, as `pnpm audit` does for the others. It reads the lock files of every project, the
// engine's too, and asks osv.dev, the public database that PyPI reports to. Only names and versions of packages from PyPI
// are sent. `uv audit` would send the names of our own as well.
import { existsSync, globSync, readFileSync } from 'node:fs';

const ENGINE = '../churngrid-engine/uv.lock';
const PYPI = 'registry = "https://pypi.org/simple"';
const locks = [...globSync('python/*/uv.lock'), ENGINE];
const stopped = (why) => {
  console.error(why);
  process.exit(1);
};
if (!existsSync(ENGINE)) stopped('The churngrid-engine repository has to be beside this one.');

/** Each package once, with the projects that use it. */
const packages = new Map();
for (const lock of locks)
  for (const entry of readFileSync(lock, 'utf8').replaceAll('\r', '').split('\n[[package]]\n').slice(1)) {
    const field = (name) => new RegExp(`^${name} = (.+)$`, 'm').exec(entry)?.[1] ?? '';
    const [name, version, source] = [JSON.parse(field('name')), field('version'), field('source')];
    // Ours are folders. Anything from another place is in no public database, so somebody has to look at it
    if (/^\{ (editable|virtual) = /.test(source)) continue;
    if (source !== `{ ${PYPI} }`) stopped(`${lock}: ${name} is not from PyPI, so nobody would hear of a fault in it.`);
    const key = `${name} ${JSON.parse(version)}`;
    packages.set(key, [...(packages.get(key) ?? []), lock]);
  }

async function ask(path, body) {
  // biome-ignore lint/style/noRestrictedGlobals: a check, and no part of what customers run
  const answer = await fetch(`https://api.osv.dev/v1/${path}`, {
    ...(body && { method: 'POST', body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(30_000),
  });
  if (!answer.ok) throw new Error(`it answered ${answer.status}`);
  return answer.json();
}
const asked = [...packages.keys()].sort();
const queries = asked.map((key) => {
  const [name, version] = key.split(' ');
  return { package: { name, ecosystem: 'PyPI' }, version };
});
try {
  const { results } = await ask('querybatch', { queries });
  if (results?.length !== asked.length) throw new Error('its answer does not fit the question');
  const found = results.flatMap(({ vulns = [] }, i) => vulns.map(({ id }) => ({ id, key: asked[i] })));
  for (const { id, key } of found) {
    const { summary = 'No summary' } = await ask(`vulns/${id}`);
    console.error(`${key}: ${summary} (https://osv.dev/vulnerability/${id})\n  in ${packages.get(key).join(', ')}`);
  }
  if (found.length > 0) process.exit(1);
  console.log(`${asked.length} Python packages without a known fault`);
} catch (e) {
  stopped(`osv.dev could not be asked, so nobody knows: ${e.cause?.message ?? e.message}`);
}
