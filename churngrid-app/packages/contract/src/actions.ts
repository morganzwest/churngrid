/** What can be done about a score, and what came of it (FR-93, FR-94). */
export const ACTION_KINDS = ['call', 'review', 'renewal', 'issues', 'price'] as const;
export type ActionKind = (typeof ACTION_KINDS)[number];
/** `noun` is what the question calls one record. */
export const actionName = (kind: ActionKind, noun: string): string =>
  ({
    call: `Call the ${noun}`,
    review: 'Book a service review',
    renewal: 'Offer an early renewal',
    issues: 'Fix open service issues',
    price: 'Review the price',
  })[kind];

export const ACTION_STATUSES = ['todo', 'doing', 'done'] as const;
export type ActionStatus = (typeof ACTION_STATUSES)[number];

/** A note by whoever finished it. "Did it work?" goes by the data instead, because people remember their successes. */
export const ACTION_OUTCOMES = ['stayed', 'left', 'early'] as const;
export type ActionOutcome = (typeof ACTION_OUTCOMES)[number];
