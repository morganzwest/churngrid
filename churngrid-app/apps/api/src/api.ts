/**
 * The API: everything the console, customers' systems and HubSpot ask for. `./churngrid` also starts it beside itself:
 *
 *   check   says how each part of the installation is doing, and fails if one does not work
 *   mail    reaches the mail server and signs in, and says why if it cannot
 */
import { serve } from '@hono/node-server';
import { makeApi } from './app.ts';
import { mailFault } from './post.ts';
import { makeParts, readSettings } from './settings.ts';

const settings = readSettings();
const { db, mailer, ...services } = makeParts(settings);
const tell = async (well: boolean, lines: string[]) => {
  process.stdout.write(`${lines.join('\n')}\n`);
  await db.close();
  process.exit(well ? 0 : 1);
};
const [, , task] = process.argv;
if (task === 'check') {
  const { lines, well } = await services.installation.check();
  await tell(well, lines);
}
if (task === 'mail') {
  const fault = mailer
    ? await mailer.check().then(
        () => undefined,
        (error) => mailFault(error),
      )
    : 'No mail server is set up.';
  await tell(!fault, [fault ?? 'The mail server takes the sign-in.']);
}
const say = (entry: object) => process.stdout.write(`${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`);
const app = makeApi({
  ...services,
  address: settings.CHURNGRID_ADDRESS,
  log: say,
});
const server = serve({ fetch: app.fetch, port: settings.CHURNGRID_PORT, hostname: settings.CHURNGRID_LISTEN }, () =>
  say({ event: 'ready' }),
);
// The front door keeps idle connections for two minutes. If this end let go first, a request could meet a closed one
if ('keepAliveTimeout' in server) server.keepAliveTimeout = 130_000;
// 100,000 records may take longer than the usual five minutes. How many can arrive at once has a limit
if ('requestTimeout' in server) server.requestTimeout = 3_600_000;
// But whoever sends nothing for five minutes has gone
if ('timeout' in server) server.timeout = 300_000;
for (const signal of ['SIGTERM', 'SIGINT'] as const)
  process.once(signal, () =>
    server.close(async () => {
      await db.close();
      process.exit(0);
    }),
  );
