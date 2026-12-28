const HOUR = 3_600_000;
/** What is written in the audit trail once an hour, however often it is done. Nobody could read the trail otherwise. */
export class Hourly {
  readonly #last = new Map<string, number>();
  due(what: string): boolean {
    return Date.now() - (this.#last.get(what) ?? 0) >= HOUR;
  }
  /** Once it is written for good. */
  done(what: string): void {
    if (this.#last.size >= 10_000) this.#last.clear();
    this.#last.set(what, Date.now());
  }
}
