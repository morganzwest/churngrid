import { type IncomingMessage, request } from 'node:http';
import { createInterface } from 'node:readline';
import { text } from 'node:stream/consumers';
import { EngineAbout, JobEvent } from '@churngrid/contract';

/** Every place at the service is taken. Nothing is wrong, and asking again a little later is all there is to do. */
export class Busy extends Error {
  override readonly name = 'Busy';
}

/** The service will not do this, and trying again will not help. The message is for the person who asked. */
export class Refused extends Error {
  override readonly name = 'Refused';
  /** A stored file is not the one that was made, which people have to be told (FR-79). */
  readonly altered: boolean;
  constructor(event: JobEvent) {
    super(event.problem);
    this.altered = event.altered ?? false;
  }
}

/** ChurnGrid's own services on the private network: the engine and the reader. Nothing here can reach the outside. */
export class Inside {
  readonly #at: URL;
  /** Longer than the service's own sign of life, so silence means that it is gone. */
  readonly #quiet: number;
  constructor(address: string, quietMs = 30_000) {
    this.#at = new URL(address);
    if (this.#at.protocol !== 'http:') throw new Error('A private service is reached over the private network');
    this.#quiet = quietMs;
  }

  #ask(method: 'GET' | 'POST', path: string, headers: Record<string, string>, body?: string, signal?: AbortSignal) {
    return new Promise<IncomingMessage>((done, fail) => {
      const asked = request(new URL(path, this.#at), {
        method,
        headers,
        timeout: this.#quiet,
        ...(signal ? { signal } : {}),
      });
      asked.on('response', done);
      asked.on('timeout', () => asked.destroy(new Error('The service went quiet')));
      asked.on('error', fail);
      asked.end(body);
    });
  }

  /** Whether it is there at all. */
  async answers(): Promise<boolean> {
    try {
      const answer = await this.#ask('GET', '/health', {}, undefined, AbortSignal.timeout(5000));
      answer.resume();
      return answer.statusCode === 200;
    } catch {
      return false;
    }
  }

  async about(): Promise<EngineAbout> {
    const answer = await this.#ask('GET', '/about', {});
    return EngineAbout.parse(JSON.parse(await text(answer)));
  }

  /** Asks for something that is answered at once, such as one score. A refusal says why in words for a person. */
  async now(token: string, input: object, signal?: AbortSignal): Promise<unknown> {
    const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
    const answer = await this.#ask('POST', '/now', headers, JSON.stringify(input), signal);
    const body = await text(answer);
    if (answer.statusCode === 503) throw new Busy('Every place is taken');
    if (answer.statusCode === 422) throw new Refused(JobEvent.parse(JSON.parse(body)));
    if (answer.statusCode === 413)
      throw new Refused({
        type: 'failed',
        problem: 'This is too much to score at once. Everybody together can still be scored.',
      });
    if (answer.statusCode !== 200) throw new Error(`The service answered ${answer.statusCode}`);
    return JSON.parse(body);
  }

  /** Runs one job and gives back its last event. Ending `signal` hangs up, which stops the job over there. */
  async job(
    token: string,
    input: object,
    options: { signal?: AbortSignal; progress?: (percent: number, doing?: string) => void } = {},
  ): Promise<JobEvent> {
    const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
    const answer = await this.#ask('POST', '/jobs', headers, JSON.stringify(input), options.signal);
    try {
      if (answer.statusCode === 503) throw new Busy('Every place is taken');
      for await (const line of createInterface({ input: answer, crlfDelay: Number.POSITIVE_INFINITY })) {
        const event = JobEvent.parse(JSON.parse(line));
        if (event.type === 'progress') options.progress?.(event.percent ?? 0, event.doing);
        if (event.type === 'done' || event.type === 'failed') return event;
      }
    } finally {
      answer.destroy();
    }
    options.signal?.throwIfAborted();
    throw new Error('The service stopped before it had finished');
  }
}
