/** Something that runs until it is stopped. Whoever started it may have failed before they could remember it. */
interface Stops {
  stop(): Promise<unknown>;
}
const stops = (what: unknown): what is Stops => typeof (what as Partial<Stops> | undefined)?.stop === 'function';

/** Waits for all of it. If one of them does not start, the others are stopped before that is said. */
export async function startTogether<T extends readonly unknown[] | []>(
  starting: T,
): Promise<{ -readonly [P in keyof T]: Awaited<T[P]> }> {
  // To the end, because one that is still starting when another fails would be left over
  const all = await Promise.allSettled(starting);
  const started = all.flatMap((one) => (one.status === 'fulfilled' && stops(one.value) ? [one.value] : []));
  return stopIfFails(started, () => Promise.all(starting));
}
/** Does what comes after a start. If that fails, what was started is stopped before that is said. */
export async function stopIfFails<T>(started: readonly Stops[], next: () => Promise<T>): Promise<T> {
  try {
    return await next();
  } catch (error) {
    // Why it failed matters more than whether they could be stopped
    await Promise.allSettled(started.map(async (one) => one.stop()));
    throw error;
  }
}
