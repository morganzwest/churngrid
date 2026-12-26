// A real worker in a process of its own, for a test that kills it in the middle of a job
import { appendFileSync } from 'node:fs';
import { connect } from '@churngrid/db';
import { Worker } from '../src/index.ts';

const [url = '', notes = ''] = process.argv.slice(2);
new Worker({
  db: connect(url),
  leaseSeconds: 2,
  pollMs: 50,
  handlers: {
    long: {
      async run(work) {
        await work.stage('first', async () => {
          appendFileSync(notes, 'first\n');
          return 'kept';
        });
        await work.stage('second', async () => {
          appendFileSync(notes, 'second started\n');
          await new Promise((done) => setTimeout(done, 60_000));
          return null;
        });
        return {};
      },
    },
  },
}).start();
