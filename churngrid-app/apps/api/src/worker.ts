/** Runs what waits in the queue, and what the installation does by the clock. */
import { sendDigests, tidyDigests } from '@churngrid/digest';
import { lookupsDue } from '@churngrid/enrich';
import { anchorAll } from '@churngrid/ledger';
import { sendDue as sendNotifications, tidy as tidyNotifications } from '@churngrid/notifications';
import { Worker } from '@churngrid/queue';
import { scoreDue, tidyBatches } from '@churngrid/scores';
import { syncDue, tidy } from '@churngrid/sources';
import { allWork } from '@churngrid/watching';
import { sealAddresses, sendDue, tidy as tidyWebhooks } from '@churngrid/webhooks';
import { makeParts, readSettings } from './settings.ts';

const settings = readSettings();
const parts = makeParts(settings);
const { db, vault, anchors, auth, mailer } = parts;
const say = (entry: object) => process.stdout.write(`${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`);
const worker = new Worker({
  db,
  handlers: allWork({ ...parts, address: settings.CHURNGRID_ADDRESS }),
  schedules: {
    'anchor-audit': {
      everySeconds: 3600,
      run: async () => {
        // Whoever runs ChurnGrid needs an alert on these two. A chain also goes when an organisation leaves
        for (const { gone, ...where } of (await anchorAll(db, anchors)).changed)
          say({ event: gone ? 'audit-chain-gone' : 'audit-chain-changed', ...where });
      },
    },
    'tidy-people': { everySeconds: 3600, run: () => auth.tidy() },
    'sync-sources': { everySeconds: 60, run: (signal) => syncDue(parts, signal) },
    'ask-companies-again': { everySeconds: 3600, run: (signal) => lookupsDue(db, signal) },
    'check-approvals': { everySeconds: 300, run: (signal) => parts.approvals.checkDue(signal) },
    'tidy-batches': { everySeconds: 300, run: (signal) => tidyBatches(parts, signal) },
    'tidy-sources': { everySeconds: 300, run: (signal) => tidy(parts, signal) },
    ...(mailer
      ? {
          'send-mail': {
            everySeconds: 2,
            run: async (signal) => void (await auth.sendWaiting((m) => mailer.send(m), signal)),
          },
          'send-digests': {
            everySeconds: 15,
            run: (signal) =>
              sendDigests(
                {
                  db,
                  address: settings.CHURNGRID_ADDRESS,
                  people: (tenant) => auth.everyone(tenant),
                  send: (m) => mailer.send(m),
                },
                signal,
              ),
          },
          'send-notifications': {
            everySeconds: 15,
            run: (signal) =>
              sendNotifications(
                {
                  db,
                  address: settings.CHURNGRID_ADDRESS,
                  reach: (tenant, user) => auth.reach(tenant, user),
                  send: (m) => mailer.send(m),
                },
                signal,
              ),
          },
        }
      : {}),
    'score-everyone': { everySeconds: 900, run: () => scoreDue(db) },
    'send-webhooks': {
      everySeconds: 2,
      run: (signal) => sendDue({ db, vault, outside: parts.hooksOutside, log: say }, signal),
    },
    'renew-hubspot': { everySeconds: 60, run: (signal) => parts.hubspot.renewDue(say, signal) },
    'answer-hubspot': { everySeconds: 2, run: (signal) => parts.evaluations.finishDue(say, signal) },
    'tidy-hubspot': { everySeconds: 3600, run: () => parts.evaluations.tidy() },
    'tidy-webhooks': { everySeconds: 3600, run: () => tidyWebhooks(db) },
    'tidy-digests': { everySeconds: 3600, run: () => tidyDigests(db) },
    'tidy-notifications': { everySeconds: 3600, run: () => tidyNotifications(db) },
    'seal-webhooks': { everySeconds: 3600, run: () => sealAddresses(parts) },
    'wrap-keys': { everySeconds: 3600, run: async () => void (await vault.wrapAgain(db)) },
  },
  log: say,
}).start();
for (const signal of ['SIGTERM', 'SIGINT'] as const)
  process.once(signal, async () => {
    await worker.stop();
    await db.close();
    process.exit(0);
  });
