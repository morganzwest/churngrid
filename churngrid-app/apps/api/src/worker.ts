/**
 * Runs what waits in the queue, and what the installation does by the clock. After a restore it first does again whatever
 * that has undone. docs/RUNNING.md says when to use this:
 *
 *   go-on   compares with what can be read of the list, when some of it is lost
 */

import type { WorkerTold } from '@churngrid/contract';
import { connect, sql } from '@churngrid/db';
import { sendDigests, tidyDigests } from '@churngrid/digest';
import { lookupsDue } from '@churngrid/enrich';
import { anchorAll } from '@churngrid/ledger';
import { sendDue as sendNotifications, tidy as tidyNotifications } from '@churngrid/notifications';
import { CannotCompare, clearDue, Leaving, Notes, privacyWork, WentBack } from '@churngrid/privacy';
import { late, Worker } from '@churngrid/queue';
import { makeDue, reportWork } from '@churngrid/reports';
import { scoreDue, tidyBatches } from '@churngrid/scores';
import { syncDue, tidy } from '@churngrid/sources';
import { allWork } from '@churngrid/watching';
import { sealAddresses, sendDue, tidy as tidyWebhooks } from '@churngrid/webhooks';
import { posting } from './post.ts';
import { makeParts, readSettings } from './settings.ts';

const settings = readSettings();
const parts = makeParts(settings);
const { db, vault, anchors, auth, mailer } = parts;
if (!settings.CHURNGRID_PRIVACY_URL) throw new Error('These settings are missing or not valid: CHURNGRID_PRIVACY_URL');
const keeper = connect(settings.CHURNGRID_PRIVACY_URL, { max: 4 });
const say = (entry: object) => process.stdout.write(`${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`);
const send = mailer && posting(auth, (mail) => mailer.send(mail), say);
const notes = new Notes({ db, keeper, vault, shelf: parts.shelf, log: say });
const leaving = new Leaving({ ...parts, keeper, notes, people: auth.closing, log: say });
/** A person who mistypes is locked out now and then. This many at once is somebody who guesses. */
const MANY_LOCKED = 5;
if (process.argv[2] === 'go-on') {
  const { back, unread, ...done } = await notes.compare({ anyway: true });
  const many = Object.entries(done).flatMap(([what, n]) => (n > 0 ? [`${n} ${what}`] : []));
  process.stdout.write(
    back
      ? `Done again: ${many.join(', ') || 'nothing'}. Could not be read: ${unread || 'whatever is missing'}.\nChurnGrid goes on within a minute. Now do the steps by hand under “After a restore” in docs/RUNNING.md.\n`
      : 'Nothing was held. Nothing was changed.\n',
  );
  await Promise.all([db.close(), keeper.close()]);
  process.exit(0);
}
const worker = new Worker({
  db,
  handlers: {
    ...allWork({ ...parts, address: settings.CHURNGRID_ADDRESS }),
    ...reportWork(parts),
    ...privacyWork({ ...parts, keeper, notes }),
  },
  schedules: {
    'anchor-audit': {
      everySeconds: 3600,
      run: async () => {
        // Whoever runs ChurnGrid needs an alert on these two. A chain also goes when a workspace or an organisation is deleted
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
    ...(send
      ? {
          'send-mail': {
            everySeconds: 2,
            run: async (signal) => void (await auth.sendWaiting(send, signal)),
          },
          'send-digests': {
            everySeconds: 15,
            run: (signal) =>
              sendDigests(
                {
                  db,
                  address: settings.CHURNGRID_ADDRESS,
                  people: (tenant) => auth.everyone(tenant),
                  send,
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
                  send,
                },
                signal,
              ),
          },
        }
      : {}),
    'score-everyone': { everySeconds: 900, run: () => scoreDue(db) },
    'remove-closed': { everySeconds: 300, run: (signal) => leaving.removeDue(signal) },
    // More often than once a night, because one of them may have been stopped
    'clear-old': { everySeconds: 900, run: () => clearDue({ db }) },
    'make-reports': { everySeconds: 900, run: () => makeDue(db) },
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
    // Alerts for whoever runs ChurnGrid. Every quarter of an hour, so that what lasts is said again and nothing twice
    'watch-installation': {
      everySeconds: 900,
      run: async () => {
        for (const kind of await late(db)) say({ event: 'jobs-late', ...kind });
        const locked = await auth.locked();
        if (locked >= MANY_LOCKED) say({ event: 'sign-ins-locked', locked });
      },
    },
    'wrap-keys': { everySeconds: 3600, run: async () => void (await vault.wrapAgain(db)) },
  },
  log: say,
});
const stop = async () => {
  await worker.stop();
  await Promise.all([db.close(), keeper.close()]);
  process.exit(0);
};
for (const signal of ['SIGTERM', 'SIGINT'] as const) process.once(signal, () => void stop());

// By itself and not among the schedules, whose place a worker that was killed keeps for ten minutes
let held: WorkerTold['held'] = 'comparing';
const alive = () =>
  void db
    .withoutTenant((tx) =>
      tx.execute(
        sql`select churngrid.program_told(${settings.CHURNGRID_RELEASE}, ${JSON.stringify({ held } satisfies WorkerTold)}::jsonb)`,
      ),
    )
    .catch(() => {});
alive();
setInterval(alive, 15_000);

// Before anything is copied, scored, sent or deleted. What a restore brought back is done again first, and as long as
// that cannot be known nothing else begins (issue 3). The database refuses it as well
for (let told = 0; held; ) {
  try {
    const { back, ...done } = await notes.compare();
    if (back) say({ event: 'went-back', ...done });
    held = null;
  } catch (error) {
    const why = error instanceof CannotCompare ? error.why : 'away';
    // Said again every quarter of an hour, like everything that needs somebody
    if (why !== held || Date.now() - told > 900_000) {
      say({ event: 'not-compared', why, error: error instanceof Error ? error.name : 'unknown' });
      told = Date.now();
    }
    held = why;
    alive();
    await new Promise((next) => setTimeout(next, 30_000));
  }
}
alive();
worker.start();

// Written down outside within seconds, so that a restore cannot undo it
const writeDown = async () => {
  let next = 5000;
  try {
    await notes.write();
  } catch (error) {
    say({ event: 'notes-not-written', error: error instanceof Error ? error.name : 'unknown' });
    // Somebody has put an earlier database under a worker that runs. It begins again, and compares first
    if (error instanceof WentBack) process.exit(1);
    next = 60_000;
  }
  setTimeout(writeDown, next);
};
void writeDown();
// Each worker counts for itself, because only it knows how much time has really passed since it looked last
const count = () => void leaving.count().catch(() => {});
count();
setInterval(count, 60_000);
