import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { end } from '../src/services.ts';
import { startTogether, stopIfFails } from '../src/together.ts';

const said = () => vi.mocked(process.stderr.write).mock.calls.flat().join('');
beforeEach(() => {
  vi.spyOn(process.stderr, 'write').mockReturnValue(true);
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe('A service of the tests', () => {
  const running = async () => {
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
    await once(child, 'spawn');
    return child;
  };

  it('is killed when it does not end, and the output says which one it was', async () => {
    const child = await running();
    const gone = once(child, 'exit');
    // As if it did not listen. Windows has no way to ask, and ends it at once
    const kill = vi.spyOn(child, 'kill').mockReturnValueOnce(true);
    await end(child, 'churngrid_engine', 200);
    expect(kill.mock.calls).toEqual([[], ['SIGKILL']]);
    expect(said()).toBe('churngrid_engine was killed, because it had not ended 0.2s after it was asked to\n');
    await gone;
  });

  it('is not spoken of when it ends by itself, and can be stopped again', async () => {
    const child = await running();
    await end(child, 'churngrid_reader');
    expect(child.signalCode ?? child.exitCode).not.toBeNull();
    await end(child, 'churngrid_reader');
    expect(said()).toBe('');
  });
});

describe('Services that start together', () => {
  const service = (stop = vi.fn(async () => {})) => ({ stop });
  const after = <T>(ms: number, what: T) => new Promise<T>((done) => setTimeout(done, ms, what));

  it('are all given back', async () => {
    const [one, two] = [service(), { connection: 'made-up' }];
    expect(await startTogether([after(5, one), two])).toEqual([one, two]);
    expect(one.stop).not.toHaveBeenCalled();
  });

  it('are stopped when one of them does not start, also those that are slower to start', async () => {
    const [ready, slow, other] = [service(), service(), { connection: 'made-up' }];
    const failing = Promise.reject(new Error('The database did not start'));
    await expect(startTogether([after(0, ready), failing, after(50, slow), other])).rejects.toThrow(
      'The database did not start',
    );
    expect(ready.stop).toHaveBeenCalledOnce();
    expect(slow.stop).toHaveBeenCalledOnce();
  });

  it('are stopped when a later step fails, and the reason is still told if one cannot be stopped', async () => {
    const broken = service(vi.fn(async () => Promise.reject(new Error('It does not stop'))));
    const fine = service();
    await expect(
      stopIfFails([broken, fine], async () => Promise.reject(new Error('No bucket could be made'))),
    ).rejects.toThrow('No bucket could be made');
    expect(fine.stop).toHaveBeenCalledOnce();
  });

  it('go on running when the later step works', async () => {
    const one = service();
    expect(await stopIfFails([one], async () => 'done')).toBe('done');
    expect(one.stop).not.toHaveBeenCalled();
  });
});
