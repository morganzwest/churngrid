import type { Handler } from '@churngrid/queue';
import type { WithEngine } from '@churngrid/recipes';
import { make, REPORT } from './work.ts';

export { eraseFromReports, listedInReports, namedInReports, namesInReports, reportsWith } from './erase.ts';
export { Reports, type ReportsPage } from './reports.ts';
export { makeDue } from './work.ts';

/** For the worker, beside the handlers of everything else. */
export const reportWork = (o: WithEngine): Record<string, Handler> => ({ [REPORT]: make(o) });
