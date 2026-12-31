/** The ways to write one ID that mean one record. */
export interface Ways {
  /** The ID itself comes first. */
  ids: string[];
  /** Whether every other way means it as well, because nobody can say yet how the source will write it. */
  every: boolean;
  /** Whether nobody has it, and another record has it in another way. Rows of other tables under it are about that one. */
  stray: boolean;
}
/** Where the same ID was found, written in any way. */
export interface Seen {
  copies: string[];
  /** Of each scoring run. They score what a copy has and what another system sent. */
  runs: string[][];
  /** Sent by another system as a record of this table. `fresh` when no source had it, as far as anybody can still tell. */
  sent: { id: string; fresh: boolean }[];
  /** In whatever else is kept here, such as single scores. */
  kept: string[];
}

/**
 * Another system can write an ID in another way than the source does. If the source has had it in one way only, a new one
 * that was sent in another way is the same record. If it has had two, they are two records, also when one has left since.
 * An ID that nobody uses means nobody, so it never stands for another one.
 *
 * `erased` says what is blocked. If this ID is, nothing is decided again, because some of its rows can be gone: it is what
 * was blocked with it. `confirmed` is what somebody has read and confirmed, and nothing else is ever added to that.
 */
export function waysOf(
  record: string,
  { copies, runs, sent, kept }: Seen,
  {
    erased = () => false,
    confirmed,
  }: { erased?: (id: string, how?: 'exact' | 'tidy') => boolean; confirmed?: Ways } = {},
): Ways {
  const blocked = erased(record);
  // One that was erased before was somebody else, or this one would be blocked too
  const others = sent.filter(({ id }) => blocked || !erased(id, 'exact'));
  const fresh = others.filter((s) => s.fresh).map((s) => s.id);
  const source = new Set([
    ...copies,
    ...others.filter((s) => !s.fresh).map((s) => s.id),
    // Two in one run are two records, because nobody can send one that is known in another way
    ...runs.flatMap((run) => (new Set(run).size > 1 ? run : run.filter((id) => !fresh.includes(id)))),
  ]);
  const used = [...source, ...fresh];
  const decided = (): { ids: string[]; every: boolean } => {
    if (blocked) {
      // With those that only files still have, because their scores went first
      const those = [...used, ...kept, ...(confirmed?.ids ?? [])];
      const every = erased(record, 'tidy');
      return { ids: every ? those : those.filter((id) => erased(id, 'exact')), every };
    }
    if (!used.includes(record) || source.size > 1) return { ids: [], every: false };
    // Whoever confirmed every way did so before the source had one
    const every = source.size === 0 || confirmed?.every === true;
    return { ids: every ? [...used, ...kept] : used, every };
  };
  const { ids, every } = decided();
  const limit = confirmed && !confirmed.every ? confirmed.ids : undefined;
  return {
    ids: [...new Set([record, ...ids.filter((id) => !limit || limit.includes(id))])],
    every: every && !limit,
    stray: confirmed ? confirmed.stray : used.length > 0 && !used.includes(record),
  };
}
