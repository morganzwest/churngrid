/** Runs what waits in the queue, and what the installation does by the clock. */
import { anchorAll } from '@churngrid/ledger';
import { Worker } from '@churngrid/queue';
import { makeParts, readSettings } from './settings.ts';

const { db, vault, anchors, auth, mailer } = makeParts(readSettings());
const worker = new Worker({
  db,
  // Each kind of work is added with the task that builds it
  handlers: {},
  schedules: {
    'anchor-audit': { everySeconds: 3600, run: async () => void (await anchorAll(db, anchors)) },
    'tidy-people': { everySeconds: 3600, run: () => auth.tidy() },
    ...(mailer
      ? {
          'send-mail': {
            everySeconds: 2,
            run: async (signal) => void (await auth.sendWaiting((m) => mailer.send(m), signal)),
          },
        }
      : {}),
    'wrap-keys': { everySeconds: 3600, run: async () => void (await vault.wrapAgain(db)) },
  },
  log: (entry) => process.stdout.write(`${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`),
}).start();
for (const signal of ['SIGTERM', 'SIGINT'] as const)
  process.once(signal, async () => {
    await worker.stop();
    await db.close();
    process.exit(0);
  });
