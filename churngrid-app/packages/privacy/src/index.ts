import type { Handler } from '@churngrid/queue';
import { CLEAR, clear } from './clear.ts';
import { DiscardRefs, discard } from './discard.ts';
import { ERASE, erase, LOOK, look } from './erase.ts';
import type { WithKeeper } from './files.ts';

export { clearDue } from './clear.ts';
export type { Counts } from './erase.ts';
export type { WithKeeper } from './files.ts';
export type { Found } from './find.ts';
export { type Rules, STANDARD } from './kept.ts';
export { Leaving, type LeavingParts } from './leaving.ts';
export { CannotCompare, type Compared, Notes, type NotesParts, WentBack } from './notes.ts';
export { FILES, type Rule, TABLES } from './places.ts';
export { Privacy, type PrivacyPage, type RequestPage, type SentPage } from './privacy.ts';

/** Both have to run while nothing else does, and the queue knows one kind of work for that. */
const alone = (record: Handler, sent: Handler): Handler => {
  const of = (refs: unknown) => (DiscardRefs.safeParse(refs).success ? sent : record);
  return { run: (work) => of(work.refs).run(work), stopped: async (...all) => of(all[4]).stopped?.(...all) };
};
/** For the worker, beside the handlers of everything else. */
export const privacyWork = (o: WithKeeper, clock?: () => Date): Record<string, Handler> => ({
  [LOOK]: look(o),
  [ERASE]: alone(erase(o), discard(o)),
  [CLEAR]: clear(o, clock),
});
