/** A worker that erases and clears, on top of what other tests start. */
import { randomBytes } from 'node:crypto';
import { connect } from '@churngrid/db';
import type { WithEngine } from '@churngrid/recipes';
import { NoteShelf, prepareBuckets } from '@churngrid/storage';
import { expect } from 'vitest';
import type { Started, Workspace } from '../../sources/test/start.ts';
import { Notes, Privacy, privacyWork, type RequestPage } from '../src/index.ts';

export async function startPrivacy(s: Started, parts: WithEngine, clock?: () => Date) {
  const { db, vault } = parts;
  const id = randomBytes(6).toString('hex');
  const bucket = `notes-${id}`;
  await prepareBuckets(s.s3, { files: s.bucket, anchors: `notes-locked-${id}`, notes: bucket });
  const keeper = connect(s.t.urls.privacy, { max: 4 });
  // As in the worker. Until an erasure is written down outside, the database holds its ID once more
  const notes = new Notes({ db, keeper, vault, shelf: new NoteShelf({ s3: s.s3, bucket }) });
  const worker = s.work(privacyWork({ ...parts, keeper, notes }, clock));
  const privacy = new Privacy(parts);
  async function ended(who: Workspace, id: string): Promise<RequestPage> {
    await expect
      .poll(async () => (await privacy.request(who, id)).state, { timeout: 120_000, interval: 100 })
      .not.toMatch(/looking|waiting/);
    return privacy.request(who, id);
  }
  type Kind = 'export' | 'erasure';
  const found = async (who: Workspace, goal: string, record: string, kind: Kind = 'erasure') =>
    ended(who, (await privacy.look(who, { goal, record, kind })).id);
  return {
    privacy,
    keeper,
    ended,
    found,
    /** The same when other IDs are like it, and somebody says whose each of them is. */
    async chosen(
      ...[who, goal, record, { same = [], other = [], kind }]: [
        ...[Workspace, string, string],
        { same?: string[]; other?: string[]; kind?: Kind },
      ]
    ) {
      const { id, state, alike } = await found(who, goal, record, kind);
      const open = alike.filter((l) => l.same === null).map((l) => l.id);
      expect({ state, open: open.sort() }).toEqual({ state: 'choosing', open: [...same, ...other].sort() });
      await privacy.choose(who, { id, same, other });
      return ended(who, id);
    },
    /** What is in the file with everything about somebody. */
    async held(who: Workspace, id: string) {
      let text = '';
      for await (const part of (await privacy.download(who, id)).body) text += part;
      return JSON.parse(text);
    },
    async stop() {
      await worker.stop();
      await keeper.close();
    },
  };
}
