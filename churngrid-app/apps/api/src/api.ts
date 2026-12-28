/** The API: everything the console, customers' systems and HubSpot ask for. */
import { serve } from '@hono/node-server';
import { makeApi } from './app.ts';
import { makeParts, readSettings } from './settings.ts';

const settings = readSettings();
const { db, ...services } = makeParts(settings);
const say = (entry: object) => process.stdout.write(`${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`);
const app = makeApi({
  ...services,
  address: settings.CHURNGRID_ADDRESS,
  proxies: settings.CHURNGRID_PROXIES,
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
