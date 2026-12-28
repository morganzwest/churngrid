/** A worker that erases and clears, on top of what other tests start. */
import { connect } from '@churngrid/db';
import type { WithEngine } from '@churngrid/recipes';
import { expect } from 'vitest';
import type { Started, Workspace } from '../../sources/test/start.ts';
import { Privacy, privacyWork, type RequestPage } from '../src/index.ts';

export function startPrivacy(s: Started, parts: WithEngine, clock?: () => Date) {
  const keeper = connect(s.t.urls.privacy, { max: 4 });
  const worker = s.work(privacyWork({ ...parts, keeper }, clock));
  const privacy = new Privacy(parts);
  async function ended(who: Workspace, id: string): Promise<RequestPage> {
    await expect
      .poll(async () => (await privacy.request(who, id)).state, { timeout: 120_000, interval: 100 })
      .not.toMatch(/looking|waiting/);
    return privacy.request(who, id);
  }
  return {
    privacy,
    keeper,
    ended,
    async found(who: Workspace, goal: string, record: string, kind: 'export' | 'erasure' = 'erasure') {
      return ended(who, (await privacy.look(who, { goal, record, kind })).id);
    },
    async stop() {
      await worker.stop();
      await keeper.close();
    },
  };
}
