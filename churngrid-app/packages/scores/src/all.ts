import { allWork as modelWork } from '@churngrid/models';
import type { Handler } from '@churngrid/queue';
import { scoreTogether, TOGETHER } from './batches.ts';
import { comparing } from './compare.ts';
import { type AfterRun, copied, KIND, score, type WithAddress } from './work.ts';

/** Everything the worker can do. */
export const allWork = (o: WithAddress, ran: AfterRun = async () => {}): Record<string, Handler> => ({
  ...modelWork(o, copied),
  [KIND]: score(o, ran),
  [TOGETHER]: scoreTogether(o),
  ...comparing(o),
});
