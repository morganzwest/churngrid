const MINUTE = 60_000;

/** So much at once and so much a minute for each organisation, so that none can keep the others waiting. */
export interface Fair {
  atOnce: number;
  waiting: number;
  perMinute: number;
}
interface Line {
  busy: number;
  queue: (() => void)[];
  since: number;
  asked: number;
}

/** The turns of the requests that this process answers. */
export class Turns {
  readonly #lines = new Map<string, Line>();
  readonly #fair: Fair;
  constructor(fair: Fair) {
    this.#fair = fair;
  }

  /** Waits for a turn and gives what ends it, or gives the seconds after which to ask again. */
  async take(whose: string): Promise<(() => void) | number> {
    const now = Date.now();
    for (const [id, line] of this.#lines) if (!line.busy && now - line.since >= MINUTE) this.#lines.delete(id);
    const line = this.#lines.get(whose) ?? { busy: 0, queue: [], since: now, asked: 0 };
    this.#lines.set(whose, line);
    if (now - line.since >= MINUTE) Object.assign(line, { since: now, asked: 0 });
    const { atOnce, waiting, perMinute } = this.#fair;
    if (line.asked >= perMinute) return Math.ceil((line.since + MINUTE - now) / 1000);
    if (line.queue.length >= waiting) return 1;
    line.asked++;
    if (line.busy < atOnce) line.busy++;
    // Whoever is done hands on the turn, so that nobody who comes later slips in between
    else await new Promise<void>((go) => line.queue.push(go));
    return () => {
      const next = line.queue.shift();
      if (next) next();
      else line.busy--;
    };
  }
}
