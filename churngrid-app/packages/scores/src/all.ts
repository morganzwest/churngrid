import { allWork as modelWork } from '@churngrid/models';
import type { Handler } from '@churngrid/queue';
import { scoreTogether, TOGETHER } from './batches.ts';
import { copied, KIND, score, type WithAddress } from './work.ts';

/** Everything the worker can do. */
export const allWork = (o: WithAddress): Record<string, Handler> => ({
  ...modelWork(o, copied),
  [KIND]: score(o),
  [TOGETHER]: scoreTogether(o),
});
