import type { Handler } from '@churngrid/queue';
import { CLEAR, clear } from './clear.ts';
import { ERASE, erase, LOOK, look } from './erase.ts';
import type { WithKeeper } from './files.ts';

export { clearDue } from './clear.ts';
export type { Counts } from './erase.ts';
export type { WithKeeper } from './files.ts';
export type { Found } from './find.ts';
export { LIMITS, type Rules, STANDARD } from './kept.ts';
export { FILES, type Rule, TABLES } from './places.ts';
export { Privacy, type PrivacyPage, type RequestPage } from './privacy.ts';

/** For the worker, beside the handlers of everything else. */
export const privacyWork = (o: WithKeeper, clock?: () => Date): Record<string, Handler> => ({
  [LOOK]: look(o),
  [ERASE]: erase(o),
  [CLEAR]: clear(o, clock),
});
