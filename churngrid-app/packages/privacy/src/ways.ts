/** The ways to write one ID that mean one record. */
export interface Ways {
  /** The ID itself comes first. */
  ids: string[];
  /** Whether every other way means it as well, because nobody can say yet how the source will write it. */
  every: boolean;
}
/** Where the same ID was found, written in any way. */
export interface Seen {
  /** In the copies. */
  copies: string[];
  /** In scoring runs, which score what a copy has and what another system sent. */
  runs: string[];
  /** Sent by another system, as a record of this table. */
  sent: string[];
  /** In whatever else is kept here, such as single scores. */
  kept: string[];
}

/**
 * Another system can write an ID in another way than the source does. If the source has it in one way only, all that were
 * sent mean one record. If it has two, they are two records. An ID that nobody uses means nobody, so it never stands for
 * another one.
 *
 * `blocked` is there once the ID is blocked. Then nothing is decided again, because some of its rows can be gone: it is
 * what was blocked with it. `confirmed` is what somebody has read and confirmed, and nothing else is ever added to that.
 */
export function waysOf(
  record: string,
  { copies, runs, sent, kept }: Seen,
  { blocked, confirmed }: { blocked?: { has: (id: string) => boolean; every: boolean }; confirmed?: Ways } = {},
): Ways {
  const source = [...new Set([...copies, ...runs.filter((id) => !sent.includes(id))])];
  const [used, all] = [
    [...source, ...sent],
    [...source, ...sent, ...kept],
  ];
  const decided = (): { others: string[]; every: boolean } => {
    if (blocked) {
      // With those that only files still have, because their scores went first
      const those = [...all, ...(confirmed?.ids ?? [])];
      return { others: blocked.every ? those : those.filter(blocked.has), every: blocked.every };
    }
    if (!used.includes(record) || source.length > 1) return { others: [], every: false };
    // Whoever confirmed every way did so before the source had one
    const every = source.length === 0 || confirmed?.every === true;
    return { others: every ? all : used, every };
  };
  const { others, every } = decided();
  const limit = confirmed && !confirmed.every ? confirmed.ids : undefined;
  return {
    ids: [...new Set([record, ...others.filter((id) => !limit || limit.includes(id))])],
    every: every && !limit,
  };
}
